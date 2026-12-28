import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createWorkspace, initialState, setProfile, setTheme, setModuleEnabled, selectPage, navItems, validateSnapshot, createDemoState, PROFILES, THEMES } from '../packages/domain/src/workspace.ts';

test('new workspace starts empty and has one chosen business without registration', () => {
  const start = initialState();
  assert.equal(start.workspace, null);
  const state = createWorkspace(start, 'one', '  Мастерская  ', 'confectionery');
  assert.equal(state.workspace?.name, 'Мастерская');
  assert.equal(state.workspace?.id, 'one');
  assert.equal(state.workspace?.profile, 'confectionery');
  assert.equal(state.workspace?.page, 'home');
  assert.equal(start.workspace, null);
  assert.throws(() => createWorkspace(state, 'two', 'Other', 'retail'), /один/);
});
test('invalid name and identifiers cannot create a workspace', () => {
  assert.throws(() => createWorkspace(initialState(), 'one', '  ', 'services'), /название/);
  assert.throws(() => createWorkspace(initialState(), 'one', 'x'.repeat(101), 'services'), /название/);
  assert.throws(() => createWorkspace(initialState(), '', 'Name', 'services'), /идентификатор/);
  assert.throws(() => createWorkspace(initialState(), 'one', 'Name', 'bad' as never), /профиль/);
});
test('all six profiles and four visual themes are present', () => {
  assert.deepEqual(Object.keys(PROFILES), ['services','confectionery','repair','retail','salon','universal']);
  assert.deepEqual(Object.keys(THEMES), ['desk','calendar','finance','modules']);
  for (const profile of Object.keys(PROFILES)) {
    const state = createWorkspace(initialState(), 'one', 'Name', profile as keyof typeof PROFILES);
    const items = navItems(state);
    assert.equal(items[0], 'home');
    assert.equal(items.at(-1), 'settings');
    assert.equal(items[1], PROFILES[profile as keyof typeof PROFILES].primary[0]);
    assert.equal(new Set(items).size, items.length);
  }
});
test('profile change preserves selected modules and existing business identity', () => {
  let state = createWorkspace(initialState(), 'one', 'Name', 'services');
  state = setModuleEnabled(state, 'stock', false);
  const next = setProfile(state, 'retail');
  assert.equal(next.workspace?.id, 'one');
  assert.equal(next.workspace?.name, 'Name');
  assert.deepEqual(next.workspace?.modules, state.workspace?.modules);
  assert.ok(!navItems(next).includes('stock'));
  assert.equal(state.workspace?.profile, 'services');
});
test('disabled pages cannot be selected and disabling current page returns home', () => {
  let s = createWorkspace(initialState(), 'one', 'Name', 'services');
  s = selectPage(s, 'orders');
  assert.equal(s.workspace?.page, 'orders');
  s = setModuleEnabled(s, 'orders', false);
  assert.equal(s.workspace?.page, 'home');
  assert.throws(() => selectPage(s, 'orders'), /недоступен/);
  assert.throws(() => setModuleEnabled(s, 'home' as never, false), /модуль/);
});
test('stored state round-trips valid data and rejects corrupt or future schema', () => {
  const s = setTheme(createWorkspace(initialState(), 'one', 'Name', 'repair'), 'finance');
  assert.deepEqual(validateSnapshot(JSON.parse(JSON.stringify(s))), s);
  assert.throws(() => validateSnapshot({ ...s, version: 2 }), /версия/);
  assert.throws(() => validateSnapshot({ ...s, theme: 'bad' }), /оформление/);
  assert.throws(() => validateSnapshot({ ...s, workspace: { ...s.workspace, modules: ['orders','orders'] } }), /модул/);
  assert.throws(() => validateSnapshot({ ...s, workspace: { ...s.workspace, modules: ['orders'], page: 'stock' } }), /раздел/);
});
test('demo is a separate state and cannot mutate real workspace or theme settings', () => {
  const real = createWorkspace(initialState(), 'one', 'Name', 'salon');
  let demo = createDemoState('calendar');
  demo = setProfile(demo, 'repair');
  assert.equal(real.workspace?.profile, 'salon');
  assert.equal(real.theme, 'desk');
  assert.equal(demo.workspace?.id, 'demo');
  assert.throws(() => validateSnapshot(demo), /демо/i);
});

test('dashboard cards can be reordered, sized, hidden, and reset without changing business', async () => {
  const { getCards, setCard, moveCard, resetCards } = await import('../packages/domain/src/workspace.ts');
  let s = createWorkspace(initialState(), 'one', 'Name', 'salon');
  const defaults = getCards(s);
  assert.equal(defaults[0].module, 'calendar');
  s = setCard(s, 'calendar', { visible: false, size: 'wide' });
  assert.equal(getCards(s).find(x => x.module === 'calendar')?.visible, false);
  s = moveCard(s, 'finance', 0);
  assert.equal(getCards(s)[0].module, 'finance');
  s = setModuleEnabled(s, 'finance', false);
  assert.ok(!getCards(s).find(x => x.module === 'finance')?.visible);
  s = resetCards(s);
  assert.equal(s.workspace?.id, 'one');
  assert.equal(getCards(s)[0].module, 'calendar');
  assert.equal(getCards(s).find(x => x.module === 'calendar')?.size, 'normal');
  assert.ok(!getCards(s).find(x => x.module === 'finance')?.visible);
  assert.deepEqual(validateSnapshot(JSON.parse(JSON.stringify(s))), s);
});
test('a change to one card setting preserves its other setting', async () => {
  const { getCards, setCard } = await import('../packages/domain/src/workspace.ts');
  let s = createWorkspace(initialState(), 'one', 'Name', 'salon');
  s = setCard(s, 'calendar', {size:'wide'});
  s = setCard(s, 'calendar', {visible:false});
  assert.deepEqual(getCards(s).find(c=>c.module==='calendar'), {module:'calendar',size:'wide',visible:false});
});
test('profile adapts default card order without resetting personalized card settings or order', async () => {
  const { getCards, setCard, moveCard } = await import('../packages/domain/src/workspace.ts');
  let s = createWorkspace(initialState(),'one','Name','salon');
  s = setCard(s,'finance',{size:'wide'});
  s = setProfile(s,'repair');
  assert.equal(getCards(s)[0].module,'orders');
  assert.equal(getCards(s).find(c=>c.module==='finance')?.size,'wide');
  s = moveCard(s,'finance',0);
  const next = setProfile(s,'retail');
  assert.equal(getCards(next)[0].module,'finance');
});
