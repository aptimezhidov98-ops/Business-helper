import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWorkspace, initialState, setCard, setModuleEnabled, setTheme, moveCard, MODULES, THEMES } from '../packages/domain/src/workspace.ts';
import { dashboardOverview } from '../packages/domain/src/dashboard.ts';

test('overview presents meaningful business summaries, not duplicate navigation or invented metrics', () => {
  const state=createWorkspace(initialState(),'one','Name','universal');
  const model=dashboardOverview(state);
  assert.equal(model.widgets.length,8);
  assert.ok(model.widgets.every(w=>w.title!==MODULES[w.module]&&w.status==='Ожидает подключения'));
  assert.ok(model.widgets.every(w=>w.value===null));
  assert.equal(new Set(model.widgets.map(w=>w.module)).size,model.widgets.length);
});
test('all four themes respect visibility and show each module only once including focus', () => {
  let state=createWorkspace(initialState(),'one','Name','salon');
  state=setCard(state,'orders',{visible:false});
  state=setModuleEnabled(state,'stock',false);
  state=moveCard(state,'finance',0);
  state=setCard(state,'finance',{size:'wide'});
  for(const theme of Object.keys(THEMES) as (keyof typeof THEMES)[]){
    const model=dashboardOverview(setTheme(state,theme));
    assert.deepEqual(model.widgets.map(w=>w.module),state.workspace!.cards.filter(c=>c.visible&&state.workspace!.modules.includes(c.module)).map(c=>c.module));
    assert.equal(model.widgets.find(w=>w.module==='finance')?.size,'wide');
    assert.ok(!model.widgets.some(w=>w.module==='orders'||w.module==='stock'));
    assert.equal(model.widgets.filter(w=>w.featured).length,theme==='finance'||theme==='calendar'?1:0);
  }
  state=setCard(state,'finance',{visible:false});
  assert.equal(dashboardOverview(setTheme(state,'finance')).widgets.some(w=>w.featured),false);
});
