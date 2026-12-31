import {test} from 'node:test';
import assert from 'node:assert/strict';
import {IDBFactory} from 'fake-indexeddb';
import {openLocalStore,validateBackup,type LocalStore} from '../apps/web/src/local-store.ts';
import {createWorkspace,setTheme,validateSnapshot} from '../packages/domain/src/workspace.ts';
const businessId='biz';
const item=(id:string)=>({businessId,id,name:'QA '+id,kind:'product' as const,unit:'piece' as const,active:true,unitCost:500,priceRule:{kind:'manual' as const,unitPrice:1000}});
async function fixture(){const factory=new IDBFactory(),s=await openLocalStore(factory,'catalog-pin'),peer=await openLocalStore(factory,'catalog-pin');await s.updateState(w=>createWorkspace(w,businessId,'QA','universal'));for(const id of ['a','b','c','d','e','f'])await s.createLocalCatalogItem(item(id),'create-'+id);await s.createLocalCatalogItem({...item('service'),kind:'service',unit:'service'},'service');await s.createLocalCatalogItem({...item('inactive'),active:false},'inactive');return {s,peer,factory};}
async function request(s:LocalStore,catalogId:string,pinned:boolean){const r=await s.readState();return {businessId,expectedRevision:r.revision,expectedPinnedIds:r.state.workspace?.pinnedCatalogIds??[],catalogId,pinned};}
test('real workspace pins explicit active stable goods/services, strict max five and same-snapshot CAS, no commercial data changes',async()=>{
 const {s,peer,factory}=await fixture();try{
  const before=await s.exportBackup(3);assert.equal(typeof s.setLocalCatalogPin,'function','Expected local persisted catalog pin');assert.ok(!Object.hasOwn(before.state.workspace!,'pinnedCatalogIds'));
  const first=await request(s,'service',true),stale=await request(peer,'a',true),saved=await s.setLocalCatalogPin(first);assert.deepEqual(saved.state.workspace?.pinnedCatalogIds,['service']);
  await assert.rejects(peer.setLocalCatalogPin(stale),/изменил|верси/i);assert.deepEqual((await s.readState()).state.workspace?.pinnedCatalogIds,['service']);
  const noOp=await s.setLocalCatalogPin(await request(s,'service',true));assert.deepEqual(noOp,saved);const reopened=await openLocalStore(factory,'catalog-pin');try{assert.deepEqual((await reopened.readState()).state.workspace?.pinnedCatalogIds,['service']);}finally{reopened.close();}
  for(const id of ['inactive','missing'])await assert.rejects(s.setLocalCatalogPin(await request(s,id,true)),/актив|каталог|позици/i);
  await assert.rejects(s.setLocalCatalogPin({...await request(s,'a',true),businessId:'other'}));await assert.rejects(s.setLocalCatalogPin({...await request(s,'a',true),expectedPinnedIds:['service','service']}));
  for(const id of ['a','b','c','d'])await s.setLocalCatalogPin(await request(s,id,true));
  assert.deepEqual((await peer.readState()).state.workspace?.pinnedCatalogIds,['service','a','b','c','d']);const atLimit=await s.exportBackup(3);
  await assert.rejects(s.setLocalCatalogPin(await request(s,'e',true)),/5|пять/i);assert.deepEqual(await s.exportBackup(3),atLimit);
  // Pin references survive a catalog deactivation and can be removed explicitly.
  await s.updateLocalCatalogItem({...item('a'),active:false},0,'deactivate');assert.deepEqual((await s.readState()).state.workspace?.pinnedCatalogIds,['service','a','b','c','d']);
  const catalog=await s.exportBackup(3);const unpin=await s.setLocalCatalogPin(await request(s,'a',false));assert.deepEqual(unpin.state.workspace?.pinnedCatalogIds,['service','b','c','d']);await s.setLocalCatalogPin(await request(s,'e',true));
  const after=await s.exportBackup(3);assert.deepEqual(after.orders,before.orders);assert.deepEqual(after.orderOperations,before.orderOperations);assert.deepEqual(after.stockLedgers,before.stockLedgers);assert.deepEqual(after.directoryRecords,catalog.directoryRecords);assert.deepEqual(after.directoryOperations,catalog.directoryOperations);assert.deepEqual(after.savedDocuments,before.savedDocuments);assert.deepEqual(after.cashMovements,before.cashMovements);
 }finally{s.close();peer.close();}
});
test('old settings/full backup without pins preserves current preference; explicit empty list restores none, strict invalid fields reject',async()=>{
 const {s,peer}=await fixture();try{
  const legacy=await s.exportBackup(3),legacyV2=await s.exportBackup(2),legacySettings=await s.exportBackup();
  await s.setLocalCatalogPin(await request(s,'a',true));await s.setLocalCatalogPin(await request(s,'service',true));const pinned=await s.exportBackup(3),pinSettings=await s.exportBackup();
  assert.deepEqual(validateBackup(pinned),pinned);assert.deepEqual(validateSnapshot(pinSettings.state),pinSettings.state);
  const sparse=Array(2);sparse[1]='a';Object.assign(sparse,{extra:'x'});
  for(const pins of [undefined,null,{},sparse,['a','a'],['a','b','c','d','e','f'],['bad id'],['x'.repeat(129)]]){
   const bad={...pinned.state,workspace:{...pinned.state.workspace!,pinnedCatalogIds:pins}};assert.throws(()=>validateSnapshot(bad));await assert.rejects(s.previewBackup({...pinned,state:bad}));
  }
  await s.updateState(w=>setTheme(w,'finance'));assert.deepEqual((await s.readState()).state.workspace?.pinnedCatalogIds,['a','service']);
  await s.restoreBackup(legacySettings,await s.previewBackup(legacySettings));assert.deepEqual((await s.readState()).state.workspace?.pinnedCatalogIds,['a','service']);
  await s.restoreBackup(legacyV2,await s.previewBackup(legacyV2));assert.deepEqual((await s.readState()).state.workspace?.pinnedCatalogIds,['a','service']);
  const stale=await request(s,'b',true);await s.restoreBackup(legacy,await s.previewBackup(legacy));assert.deepEqual((await s.readState()).state.workspace?.pinnedCatalogIds,['a','service']);await assert.rejects(s.setLocalCatalogPin(stale),/изменил|верси/i);
  await assert.rejects(peer.setLocalCatalogPin(stale),/восстановлен|обновите/i);
  for(const id of ['a','service'])await s.setLocalCatalogPin(await request(s,id,false));const empty=await s.exportBackup();assert.deepEqual(empty.state.workspace?.pinnedCatalogIds,[]);
  await s.restoreBackup(pinSettings,await s.previewBackup(pinSettings));assert.deepEqual((await s.readState()).state.workspace?.pinnedCatalogIds,['a','service']);await s.restoreBackup(empty,await s.previewBackup(empty));assert.deepEqual((await s.readState()).state.workspace?.pinnedCatalogIds,[]);
  const target=await openLocalStore(new IDBFactory(),'pin-restored');try{await target.restoreBackup(pinned,await target.previewBackup(pinned));assert.deepEqual((await target.readState()).state.workspace?.pinnedCatalogIds,['a','service']);}finally{target.close();}
 }finally{s.close();peer.close();}
});

test('older template-bearing settings restore also retains same-business pins while explicit empty full backup clears them',async()=>{
 const {s,peer}=await fixture();try{
  const {defaultDocumentTemplate,documentTemplateDraft,documentTemplate}=await import('../packages/domain/src/document-template.ts'),base=defaultDocumentTemplate(businessId);
  await s.saveLocalDocumentTemplate(base,{...documentTemplateDraft(base),requisites:'QA оформление'});const old=await s.exportBackup();
  assert.equal(old.state.workspace?.pinnedCatalogIds,undefined);await s.setLocalCatalogPin(await request(s,'a',true));const pinned=await s.exportBackup(3);
  await s.restoreBackup(old,await s.previewBackup(old));const settings=(await s.readState()).state.workspace!;assert.deepEqual(settings.pinnedCatalogIds,['a']);assert.equal(documentTemplate(settings).requisites,'QA оформление');
  await s.setLocalCatalogPin(await request(s,'a',false));const empty=await s.exportBackup(3);assert.deepEqual(empty.state.workspace?.pinnedCatalogIds,[]);
  await s.restoreBackup(pinned,await s.previewBackup(pinned));assert.deepEqual((await s.readState()).state.workspace?.pinnedCatalogIds,['a']);
  await s.restoreBackup(empty,await s.previewBackup(empty));assert.deepEqual((await s.readState()).state.workspace?.pinnedCatalogIds,[]);assert.deepEqual((await s.exportBackup(3)).directoryRecords,pinned.directoryRecords);
 }finally{s.close();peer.close();}
});
