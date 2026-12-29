import { createWorkspace, initialState, PROFILES, validateSnapshot, type ProfileId, type WorkspaceState } from '../../../packages/domain/src/workspace.ts';

import { createOrderStores,makeOrderStore,type LocalOrderStore } from './order-store.ts';
import { createDirectoryStores,makeDirectoryStore,type LocalDirectoryStore } from './directory-store.ts';

export type StateRecord = { readonly revision: number; readonly state: WorkspaceState };
export type SetupDraft = { readonly name: string; readonly profile: ProfileId };
export type JournalEntry = { readonly revision: number; readonly businessId: string | null };
export type LocalBackup = { readonly formatVersion: 1; readonly state: WorkspaceState };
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
const DB_VERSION = 4;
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
export function validateBackup(input: unknown): LocalBackup {
  if (typeof input !== 'object' || input === null || !('formatVersion' in input) ||
      input.formatVersion !== 1 || !('state' in input) || Object.keys(input).length !== 2) {
    throw new Error('Не поддерживается версия резервной копии.');
  }
  return { formatVersion: 1, state: validateSnapshot(input.state) };
}
function validateDraft(value: unknown): SetupDraft {
  if (typeof value !== 'object' || value === null || !('name' in value) || !('profile' in value) || typeof value.name !== 'string' || value.name.length > 100 || typeof value.profile !== 'string' || !Object.hasOwn(PROFILES,value.profile)) throw new Error('Некорректный черновик.');
  return { name:value.name,profile:value.profile as ProfileId };
}
export interface LocalStore extends LocalOrderStore,LocalDirectoryStore {
  saveSetupDraft(draft: Partial<SetupDraft>): Promise<void>;
  readSetupDraft(): Promise<SetupDraft | null>;
  readJournal(): Promise<JournalEntry[]>;
  createFromDraft(id:string,expected:SetupDraft):Promise<StateRecord>;
  readState(): Promise<StateRecord>;
  updateState(change: (state: WorkspaceState) => WorkspaceState): Promise<StateRecord>;
  replaceState(expectedRevision: number, proposed: WorkspaceState): Promise<StateRecord>;
  exportBackup(): Promise<LocalBackup>;
  restoreBackup(input: unknown, expectedRevision: number): Promise<StateRecord>;
  close(): void;
}
export function openLocalStore(factory: IDBFactory = indexedDB, name = 'business-helper-local'): Promise<LocalStore> {
  return new Promise((resolve, reject) => {
    const request = factory.open(name, DB_VERSION);
    let refused = false;
    let migrationError: unknown;
    request.onupgradeneeded = event => {
      createOrderStores(request.result);
      createDirectoryStores(request.result);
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
      resolve(makeStore(request.result));
    };
  });
}
function makeStore(db: IDBDatabase): LocalStore {
  let closed = false;
  function close() { closed = true; db.close(); }
  db.onversionchange = close;

  // Critical: report success only after the transaction commits, not when put() succeeds.
  function run(write: boolean, change?: (value: StateRecord) => WorkspaceState, expectedDraft?:SetupDraft): Promise<StateRecord> {
    return new Promise((resolve, reject) => {
      if (closed) { reject(new Error('Локальная база закрыта или обновлена. Откройте приложение снова.')); return; }
      const tx = db.transaction(STORE, write ? 'readwrite' : 'readonly');
      const store = tx.objectStore(STORE);
      let result: StateRecord | undefined, failure: unknown;
      tx.oncomplete = () => result ? resolve(result) : reject(new Error('Не удалось прочитать локальные данные.'));
      tx.onabort = () => reject(failure ?? tx.error ?? new Error('Сохранение прервано. Повторите операцию.'));
      const request = store.get(KEY);
      function fail(error:unknown) {
        failure = error instanceof DOMException && error.name === 'TransactionInactiveError' ? new Error('Сохранение прервано.',{cause:error}) : error;
        try { tx.abort(); } catch { /* it may already be aborting */ }
      }
      function apply(current:StateRecord) {
        if (!write || !change) { result = current; return; }
        const state = validateSnapshot(change(current));
        if(current.state.workspace&&state.workspace?.id!==current.state.workspace.id)throw new Error('Нельзя заменить идентификатор действующего бизнеса.');
        if (current.revision === Number.MAX_SAFE_INTEGER) throw new Error('Достигнут предел версий.');
        result = { revision: current.revision + 1, state };
        // The state, revision journal and removal of a completed setup draft commit together.
        store.put({revision:result.revision,businessId:state.workspace?.id ?? null},journalKey(result.revision));
        if (state.workspace && !current.state.workspace) store.delete(DRAFT_KEY);
        store.put(result, KEY);
      }
      request.onsuccess = () => {
        try {
          const current = request.result === undefined ? initialRecord() : validateRecord(request.result);
          if(!expectedDraft){apply(current);return;}
          if(current.state.workspace)throw new Error('Бизнес уже создан в другом окне.');
          const get=store.get(DRAFT_KEY);
          get.onsuccess=()=>{
            try{
              const actual=get.result===undefined?{name:'',profile:'universal' as const}:validateDraft(get.result);
              if(actual.name!==expectedDraft.name||actual.profile!==expectedDraft.profile)throw new DraftConflictError(actual);
              apply(current);
            }catch(e){fail(e);}
          };
        } catch (error) { fail(error); }
      };
    });
  }
  function replace(expected: number, proposed: WorkspaceState, restore = false) {
    return run(true, current => {
      const validated = validateSnapshot(proposed);
      if (current.revision !== expected) throw new LocalConflictError(current, validated);
      if (restore && current.state.workspace && current.state.workspace.id !== validated.workspace?.id)
        throw new Error('Резервная копия другого бизнеса. Текущие данные сохранены.');
      return validated;
    });
  }
  function readDraft(): Promise<SetupDraft|null> {
    return new Promise((resolve,reject) => {
      if (closed) { reject(new Error('Локальная база закрыта или обновлена.')); return; }
      const tx=db.transaction(STORE,'readonly');
      const get=tx.objectStore(STORE).get(DRAFT_KEY);
      let result:SetupDraft|null=null, failure:unknown;
      get.onsuccess=()=>{try { result=get.result===undefined?null:validateDraft(get.result); } catch(e) { failure=e; }};
      tx.oncomplete=()=>failure?reject(failure):resolve(result);
      tx.onabort=()=>reject(tx.error??new Error('Чтение прервано.'));
    });
  }
  function saveDraft(draft:Partial<SetupDraft>):Promise<void> {
    return new Promise((resolve,reject)=>{
      if(closed){reject(new Error('Локальная база закрыта или обновлена.'));return;}
      if(Object.keys(draft).some(k=>k!=='name'&&k!=='profile')){reject(new Error('Некорректный черновик.'));return;}
      const tx=db.transaction(STORE,'readwrite'), store=tx.objectStore(STORE);
      const get=store.get(KEY);
      let failure:unknown;
      tx.oncomplete=()=>resolve();
      tx.onabort=()=>reject(failure??tx.error??new Error('Сохранение черновика прервано.'));
      get.onsuccess=()=>{
        try {
          // A stale onboarding tab cannot recreate a draft after business creation.
          if (get.result!==undefined && validateRecord(get.result).state.workspace) throw new Error('Бизнес уже создан в другом окне.');
          const previous=store.get(DRAFT_KEY);
          previous.onsuccess=()=>{
            try {
              const base=previous.result===undefined?{name:'',profile:'universal'}:validateDraft(previous.result);
              store.put(validateDraft({...base,...draft}),DRAFT_KEY);
            } catch(e) { failure=e; try{tx.abort();}catch{} }
          };
        } catch(e) { failure=e; try{tx.abort();}catch{} }
      };
    });
  }
  function readJournal():Promise<JournalEntry[]> {
    return new Promise((resolve,reject)=>{
      if(closed){reject(new Error('Локальная база закрыта или обновлена.'));return;}
      const tx=db.transaction(STORE,'readonly'), cursor=tx.objectStore(STORE).openCursor();
      const entries:JournalEntry[]=[];
      cursor.onsuccess=()=>{
        const row=cursor.result;
        if(!row)return;
        if(typeof row.key==='string'&&row.key.startsWith('journal:')) entries.push(row.value as JournalEntry);
        row.continue();
      };
      tx.oncomplete=()=>resolve(entries);
      tx.onabort=()=>reject(tx.error??new Error('Чтение журнала прервано.'));
    });
  }
  const readWorkspace=(raw:unknown)=>{
    const state=raw===undefined?initialRecord():validateRecord(raw);
    if(!state.state.workspace)throw new Error('Сначала создайте бизнес.');
    return state.state.workspace;
  };
  const readWorkspaceId=(raw:unknown)=>readWorkspace(raw).id;
  const orderStore=makeOrderStore(db,raw=>{const workspace=readWorkspace(raw);return {businessId:workspace.id,businessName:workspace.name};},()=>closed);
  const directoryStore=makeDirectoryStore(db,readWorkspaceId,()=>closed);
  return {
    ...orderStore,...directoryStore,
    saveSetupDraft:saveDraft, readSetupDraft:readDraft, readJournal,
    createFromDraft:(id,expected)=>run(true,current=>createWorkspace(current.state,id,expected.name,expected.profile),validateDraft(expected)),
    readState: () => run(false),
    updateState: change => run(true, current => change(current.state)),
    replaceState: (expected, proposed) => replace(expected, proposed),
    exportBackup: async () => ({ formatVersion: 1, state: (await run(false)).state }),
    restoreBackup: async (input, expected) => replace(expected, validateBackup(input).state, true),
    close,
  };
}
