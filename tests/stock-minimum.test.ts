import {test} from 'node:test';
import assert from 'node:assert/strict';
import {IDBFactory} from 'fake-indexeddb';
import {openLocalStore,validateBackup,type LocalStore} from '../apps/web/src/local-store.ts';
import {belowStockMinimum,stockMinimumCommand} from '../apps/web/src/stock-view.ts';
import {buildPurchaseDocument} from '../apps/web/src/purchase-document.ts';
import {purchaseFixture} from './purchase-fixture.ts';
import {createWorkspace,setTheme} from '../packages/domain/src/workspace.ts';
import type {StockMinimumCommand} from '../packages/domain/src/stock-minimum.ts';
async function command(s:LocalStore,id:string,input:string){const snapshot=await s.readLocalStockDirectory(),row=snapshot.rows.find(r=>r.item.id===id)!;return stockMinimumCommand(snapshot,row,input);}
const withoutRevision=<T extends {workspaceRevision:number}>(value:T)=>{const {workspaceRevision:_,...rest}=value;return rest;};
test('thresholds are informational after allocations; formats 4 and 3 retain independent stock and order bytes; malformed, off and equality',async()=>{
 const {s,peer,intake}=await purchaseFixture();
 try{
  const initial=await s.exportBackup(4),snapshot=await s.readLocalStockDirectory(),purchase=buildPurchaseDocument(snapshot);
  assert.equal(initial.state.workspace?.stockMinimums,undefined);assert.equal(snapshot.rows.some(belowStockMinimum),false);
  const shared=await command(s,'shared','2'),free=await command(s,'free','0,125');
  await s.setLocalStockMinimum(shared);const after=await s.readLocalStockDirectory(),row=after.rows.find(r=>r.item.id==='shared')!;
  assert.equal(row.summary!.physicalMilli,5000);assert.equal(row.summary!.reservedMilli,5000);assert.equal(row.summary!.availableMilli,0);assert.equal(row.minimumMilli,2000);assert.equal(belowStockMinimum(row),true);
  assert.deepEqual(withoutRevision(buildPurchaseDocument(after)),withoutRevision(purchase));
  const full=await s.exportBackup(4);for(const field of ['orders','orderOperations','directoryRecords','directoryOperations','stockLedgers','costingVersions'] as const)assert.deepEqual(full[field],initial[field]);
  assert.deepEqual(full.state.workspace?.stockMinimums,[{catalogId:'shared',minimumMilli:2000}]);assert.deepEqual(validateBackup(full),full);
  const invalidCases:StockMinimumCommand[]=[{...shared,expectedWorkspaceRevision:after.workspaceRevision,minimumMilli:-1},{...shared,expectedWorkspaceRevision:after.workspaceRevision,minimumMilli:1001},{...shared,expectedWorkspaceRevision:after.workspaceRevision,minimumMilli:Number.MAX_SAFE_INTEGER+1},{...shared,expectedWorkspaceRevision:after.workspaceRevision,businessId:'elsewhere'},{...shared,expectedWorkspaceRevision:after.workspaceRevision,catalogId:'untracked'},{...shared,expectedWorkspaceRevision:after.workspaceRevision,unit:'kg'},{...shared,expectedWorkspaceRevision:after.workspaceRevision,expectedGeneration:1},{...shared,expectedWorkspaceRevision:after.workspaceRevision,expectedCatalogRevision:2}];
  for(const bad of invalidCases)await assert.rejects(s.setLocalStockMinimum(bad));
  await assert.rejects(s.setLocalStockMinimum(free),/изменил/i);assert.deepEqual(await s.exportBackup(4),full);
  await assert.rejects(command(s,'untracked','2'),/складской учёт/i);
  await s.setLocalStockMinimum(await command(s,'free','0,125'));assert.equal((await s.readLocalStockDirectory()).rows.find(r=>r.item.id==='free')?.minimumMilli,125);
  await intake(); // still all received pieces consumed by prior unmet need
  assert.equal(belowStockMinimum((await s.readLocalStockDirectory()).rows.find(r=>r.item.id==='shared')!),true);
  const current=await command(s,'shared','1');await peer.applyLocalStock({businessId:'biz',catalogId:'shared',unit:'piece',opId:'later-intake',expectedRevision:current.expectedLedgerRevision,action:{type:'intake',quantityMilli:3000}});
  await assert.rejects(s.setLocalStockMinimum(current),/изменил/i);
  const next=await s.readLocalStockDirectory(),available=next.rows.find(r=>r.item.id==='shared')!.summary!.availableMilli;assert.equal(available,2000);assert.equal(belowStockMinimum(next.rows.find(r=>r.item.id==='shared')!),false);
  const before=await s.exportBackup(4),same=await s.setLocalStockMinimum(await command(s,'shared','2'));assert.equal(same.revision,before.revision);assert.deepEqual(await s.exportBackup(4),before);
  await s.setLocalStockMinimum(await command(s,'shared',''));assert.equal((await s.readLocalStockDirectory()).rows.find(r=>r.item.id==='shared')?.minimumMilli,undefined);
 }finally{s.close();peer.close();}
});
test('full archive restores exact thresholds and absent legacy default; settings-only preserves, rejects forged references and changes',async()=>{
 const f=new IDBFactory(),s=await openLocalStore(f,'minimum-archive'),target=await openLocalStore(new IDBFactory(),'target');
 await s.updateState(w=>createWorkspace(w,'biz','QA','universal'));
 await s.createLocalCatalogItem({businessId:'biz',id:'sku',name:'QA',kind:'product',unit:'piece',priceRule:{kind:'manual',unitPrice:null}},'create');
 await s.applyLocalStock({businessId:'biz',catalogId:'sku',unit:'piece',opId:'opening',expectedRevision:0,action:{type:'opening',quantityMilli:0}});
 try{
  const legacy=await s.exportBackup(3),settings=await s.exportBackup();await s.setLocalStockMinimum(await command(s,'sku','2'));const enabled=await s.exportBackup(3);
  assert.equal((await target.restoreBackup(enabled,await target.previewBackup(enabled))).state.workspace?.stockMinimums?.[0].minimumMilli,2000);
  assert.equal(belowStockMinimum((await target.readLocalStockDirectory()).rows[0]),true);
  assert.equal((await s.exportBackup()).state.workspace?.stockMinimums,undefined);
  await s.restoreBackup(settings,await s.previewBackup(settings));assert.deepEqual((await s.readState()).state.workspace?.stockMinimums,enabled.state.workspace?.stockMinimums);
  await s.updateState(w=>setTheme(w,'finance'));assert.deepEqual((await s.readState()).state.workspace?.stockMinimums,enabled.state.workspace?.stockMinimums);
  await assert.rejects(s.updateState(w=>({...w,workspace:{...w.workspace!,stockMinimums:[]}})),/полной резервной/i);
  const before=await s.exportBackup(3);
  for(const rows of [[{catalogId:'missing',minimumMilli:2000}],[{catalogId:'sku',minimumMilli:1500}],[{catalogId:'sku',minimumMilli:0}],[{catalogId:'sku',minimumMilli:2000},{catalogId:'sku',minimumMilli:4000}]]){
   const bad={...enabled,state:{...enabled.state,workspace:{...enabled.state.workspace!,stockMinimums:rows}}};await assert.rejects(s.previewBackup(bad));
  }
  await assert.rejects(s.previewBackup({formatVersion:1,state:{...enabled.state,workspace:{...enabled.state.workspace!,stockMinimums:[]}}}),/полной резервной/i);
  assert.deepEqual(await s.exportBackup(3),before);
  const oldCommand=await command(s,'sku','4');await s.restoreBackup(legacy,await s.previewBackup(legacy));assert.equal((await s.readState()).state.workspace?.stockMinimums,undefined);assert.equal(belowStockMinimum((await s.readLocalStockDirectory()).rows[0]),false);await assert.rejects(s.setLocalStockMinimum(oldCommand));
  assert.deepEqual(await s.readRestoreReserve(),before);await s.setLocalStockMinimum(await command(s,'sku','0'));assert.deepEqual((await s.readState()).state.workspace?.stockMinimums,[]);
  const off=await s.exportBackup(3);await target.restoreBackup(off,await target.previewBackup(off));assert.deepEqual((await target.readState()).state.workspace?.stockMinimums,[]);assert.equal(belowStockMinimum((await target.readLocalStockDirectory()).rows[0]),false);
 }finally{s.close();target.close();}
});
