import assert from 'node:assert/strict';
import { test } from 'node:test';
import { IDBFactory } from 'fake-indexeddb';
import { openLocalStore, LocalConflictError } from '../apps/web/src/local-store.ts';
import { createWorkspace, setTheme, setProfile, createDemoState } from '../packages/domain/src/workspace.ts';

const create = (factory: IDBFactory) => openLocalStore(factory, 'test');
async function seeded(factory: IDBFactory) {
  const store = await create(factory);
  await store.updateState(s => createWorkspace(s, 'one', 'Мастерская', 'salon'));
  return store;
}
test('committed state persists after close and reopening', async () => {
  const f = new IDBFactory(), store = await seeded(f);
  const x = await store.updateState(s => setTheme(s, 'finance'));
  store.close();
  const next = await create(f);
  assert.deepEqual(await next.readState(), x);
  assert.equal(x.revision, 2);
  next.close();
});
test('failed state transformation does not commit or erase data', async () => {
  const f = new IDBFactory(), store = await seeded(f);
  const before = await store.readState();
  await assert.rejects(store.updateState(() => { throw new DOMException('Disk full', 'QuotaExceededError'); }), /Disk full/);
  assert.deepEqual(await store.readState(), before);
  await assert.rejects(store.updateState(() => createDemoState()), /демо/i);
  assert.deepEqual(await store.readState(), before);
  const after = await store.updateState(s => setTheme(s, 'calendar'));
  assert.equal(after.revision, before.revision + 1);
  store.close();
});
test('two connections apply settings to latest state without losing another change', async () => {
  const f = new IDBFactory(), a = await seeded(f), b = await create(f);
  await Promise.all([a.updateState(s => setProfile(s, 'repair')), b.updateState(s => setTheme(s, 'modules'))]);
  const x = await a.readState();
  assert.equal(x.state.workspace?.profile, 'repair');
  assert.equal(x.state.theme, 'modules');
  assert.equal(x.revision, 3);
  a.close(); b.close();
});
test('stale full-state edit preserves current and proposed data on conflict', async () => {
  const f = new IDBFactory(), a = await seeded(f), b = await create(f);
  const before = await b.readState(), proposed = setTheme(before.state, 'calendar');
  const current = await a.updateState(s => setProfile(s, 'retail'));
  await assert.rejects(b.replaceState(before.revision, proposed), (e: unknown) => {
    assert.ok(e instanceof LocalConflictError);
    assert.deepEqual(e.current, current);
    assert.deepEqual(e.proposed, proposed);
    return true;
  });
  assert.deepEqual(await b.readState(), current);
  a.close(); b.close();
});
test('invalid or incompatible backup never replaces the existing state', async () => {
  const f = new IDBFactory(), a = await seeded(f), before = await a.readState();
  const backup = await a.exportBackup();
  await assert.rejects(a.restoreBackup({...backup, formatVersion: 999}, before.revision), /версия/i);
  await assert.rejects(a.restoreBackup({...backup, state: {...backup.state, workspace: {...backup.state.workspace, id: 'foreign'}}}, before.revision), /бизнес/i);
  assert.deepEqual(await a.readState(), before);
  a.close();
});
test('validated backup restore is explicitly revision-checked and atomic', async () => {
  const f = new IDBFactory(), a = await seeded(f);
  const backup = await a.exportBackup();
  const current = await a.updateState(s => setTheme(s, 'finance'));
  await assert.rejects(a.restoreBackup(backup, current.revision - 1), LocalConflictError);
  const restored = await a.restoreBackup(backup, current.revision);
  assert.deepEqual(restored.state, backup.state);
  assert.equal(restored.revision, current.revision + 1);
  a.close();
});
test('older app cannot open a newer database schema', async () => {
  const f = new IDBFactory();
  const request = f.open('test', 3);
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  db.close();
  await assert.rejects(create(f), /верси/i);
});
test('aborted IndexedDB transaction never reports success and can be retried once', async () => {
  const f = new IDBFactory(), a = await seeded(f);
  const before = await a.readState();
  const rawOpen = f.open('test', 2);
  const raw = await new Promise<IDBDatabase>((resolve, reject) => {
    rawOpen.onsuccess = () => resolve(rawOpen.result);
    rawOpen.onerror = () => reject(rawOpen.error);
  });
  const rawStore = raw.transaction('workspace_state').objectStore('workspace_state');
  const proto = Object.getPrototypeOf(rawStore) as IDBObjectStore;
  const original = proto.put;
  // Fault injection against the actual in-memory IndexedDB transaction, not a mock success.
  proto.put = function (this: IDBObjectStore, ...args: Parameters<IDBObjectStore['put']>) {
    const request = original.apply(this, args);
    this.transaction.abort();
    return request;
  };
  try {
    await assert.rejects(a.updateState(s => setTheme(s, 'calendar')), /прервано|abort/i);
  } finally { proto.put = original; raw.close(); }
  assert.deepEqual(await a.readState(), before);
  const saved = await a.updateState(s => setTheme(s, 'calendar'));
  assert.equal(saved.revision, before.revision + 1);
  a.close();
});
test('schema upgrade closes the stale connection before it can overwrite data', async () => {
  const f = new IDBFactory(), a = await seeded(f);
  const before = await a.readState();
  const request = f.open('test', 3);
  const upgraded = await new Promise<IDBDatabase>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  await assert.rejects(a.updateState(s => setTheme(s, 'calendar')), /закрыта|обновлена/);
  const check = upgraded.transaction('workspace_state').objectStore('workspace_state').get('current');
  const stored = await new Promise<unknown>((resolve, reject) => {
    check.onsuccess = () => resolve(check.result);
    check.onerror = () => reject(check.error);
  });
  assert.deepEqual(stored, before);
  upgraded.close();
});

async function legacyDatabase(factory: IDBFactory, bad = false) {
  const request = factory.open('test', 1);
  request.onupgradeneeded = () => {
    const store = request.result.createObjectStore('workspace_state');
    const state = createWorkspace({version:1,theme:'desk',workspace:null},'one','Legacy','repair');
    const {cards: _cards, ...withoutCards} = state.workspace!;
    store.put({revision:7,state:{...state,workspace:bad?{...withoutCards,profile:'unknown'}:withoutCards}},'current');
  };
  const db = await new Promise<IDBDatabase>((resolve,reject)=>{
    request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);
  });
  db.close();
}
test('real schema migration preserves revision, identity, and settings', async () => {
  const f = new IDBFactory();
  await legacyDatabase(f);
  const a = await create(f);
  const saved = await a.readState();
  assert.equal(saved.revision,7);
  assert.equal(saved.state.workspace?.id,'one');
  assert.equal(saved.state.workspace?.name,'Legacy');
  assert.equal(saved.state.workspace?.profile,'repair');
  assert.equal(saved.state.workspace?.cards[0].module,'orders');
  a.close();
});
test('failed schema migration rolls back and preserves old database version', async () => {
  const f = new IDBFactory();
  await legacyDatabase(f,true);
  await assert.rejects(create(f),/миграц|abort/i);
  const req=f.open('test',1);
  const db=await new Promise<IDBDatabase>((resolve,reject)=>{req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);});
  assert.equal(db.version,1);
  const get=db.transaction('workspace_state').objectStore('workspace_state').get('current');
  const stored=await new Promise<{state:{workspace:{profile:string}}}>((resolve,reject)=>{get.onsuccess=()=>resolve(get.result);get.onerror=()=>reject(get.error);});
  assert.equal(stored.state.workspace.profile,'unknown');
  db.close();
});
test('onboarding draft is isolated and persists without creating a business', async () => {
  const f = new IDBFactory(), a = await create(f);
  await a.saveSetupDraft({name:'Черновик салона',profile:'salon'});
  a.close();
  const b = await create(f);
  assert.deepEqual(await b.readSetupDraft(),{name:'Черновик салона',profile:'salon'});
  assert.equal((await b.readState()).state.workspace,null);
  await b.updateState(s=>createWorkspace(s,'one','Салон','salon'));
  assert.equal(await b.readSetupDraft(),null);
  const journal = await b.readJournal();
  assert.equal(journal.length,1);
  assert.equal(journal[0].revision,1);
  assert.equal(journal[0].businessId,'one');
  b.close();
});
test('failed save does not add a journal entry or destroy onboarding draft', async () => {
  const f = new IDBFactory(), a = await create(f);
  await a.saveSetupDraft({name:'Черновик',profile:'repair'});
  await assert.rejects(a.updateState(()=>{throw new Error('test failure');}),/test failure/);
  assert.equal((await a.readJournal()).length,0);
  assert.deepEqual(await a.readSetupDraft(),{name:'Черновик',profile:'repair'});
  a.close();
});
test('stale onboarding tab cannot save a draft into an existing business', async () => {
  const f = new IDBFactory(), a = await create(f), b = await create(f);
  await a.saveSetupDraft({name:'Салон',profile:'salon'});
  await b.updateState(s=>createWorkspace(s,'one','Салон','salon'));
  await assert.rejects(a.saveSetupDraft({name:'Чужой черновик',profile:'retail'}),/другом окне/);
  assert.equal(await a.readSetupDraft(),null);
  assert.equal((await a.readState()).state.workspace?.name,'Салон');
  a.close();b.close();
});
test('a valid settings backup restores directly into a fresh empty database', async () => {
  const f = new IDBFactory(), old = await seeded(f);
  const backup = await old.exportBackup();
  const fresh = await create(new IDBFactory());
  const restored = await fresh.restoreBackup(backup,0);
  assert.deepEqual(restored.state, backup.state);
  old.close();fresh.close();
});
test('independent edits of two setup-draft fields do not overwrite each other', async () => {
  const f = new IDBFactory(), a = await create(f), b = await create(f);
  await a.saveSetupDraft({name:'Первый',profile:'universal'});
  await Promise.all([a.saveSetupDraft({name:'Второй'}),b.saveSetupDraft({profile:'salon'})]);
  assert.deepEqual(await a.readSetupDraft(),{name:'Второй',profile:'salon'});
  a.close();b.close();
});
test('creating a business cannot silently use a stale version of the onboarding draft', async () => {
  const f = new IDBFactory(), a = await create(f), b = await create(f);
  await a.saveSetupDraft({name:'Первый',profile:'universal'});
  const expected = (await a.readSetupDraft())!;
  await b.saveSetupDraft({name:'Второй'});
  await assert.rejects(a.createFromDraft('one',expected), /другом окне/);
  assert.equal((await a.readState()).state.workspace,null);
  const latest = (await a.readSetupDraft())!;
  const result = await a.createFromDraft('one',latest);
  assert.equal(result.state.workspace?.name,'Второй');
  assert.equal(await a.readSetupDraft(),null);
  a.close();b.close();
});
