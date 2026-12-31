import {test} from 'node:test';
import assert from 'node:assert/strict';
import {IDBFactory} from 'fake-indexeddb';
import {createClient,updateClient,snapshotClient} from '../packages/domain/src/clients.ts';
import {createCatalogItem,updateCatalogItem,snapshotCatalogItem,type CatalogItem} from '../packages/domain/src/catalog.ts';
import {createOrder} from '../packages/domain/src/orders.ts';
import {openLocalStore,validateBackup} from '../apps/web/src/local-store.ts';
import {createWorkspace} from '../packages/domain/src/workspace.ts';
import {prepareDirectoryMerge,prepareDirectoryReplacement,previewDirectoryImport} from '../apps/web/src/directory-csv.ts';
import {hasCostingReceipt} from '../apps/web/src/directory-store.ts';
const businessId='biz',none={kind:'none'} as const,fixed={kind:'fixed',amount:500} as const,percent={kind:'percent',basisPoints:2500} as const;
const cInput={businessId,id:'client',name:'QA Клиент',phone:null,contact:null,note:null};
const itemInput={businessId,id:'item',name:'QA Товар',kind:'product',unit:'piece',active:true,unitCost:500,priceRule:{kind:'manual',unitPrice:1000}} as const;
const line=(item:CatalogItem)=>({id:'a',label:item.name,unit:item.unit,quantityMilli:1000,unitPrice:item.unitPrice,unitCost:item.unitCost,catalogSnapshot:snapshotCatalogItem(item,businessId)});
const itemEdit=(item:CatalogItem)=>{const {revision,unitPrice,...input}=item;return input;};
test('typed prepayment rules distinguish client inherit from explicit none, preserve historical snapshots and reject invalid shapes',()=>{
 const legacy=createClient(cInput);assert.equal('prepaymentRule'in legacy,false);assert.equal('prepaymentRule'in snapshotClient(legacy,businessId),false);
 const a=createClient({...cInput,prepaymentRule:none});assert.deepEqual(a.prepaymentRule,none);assert.deepEqual(snapshotClient(a,businessId).prepaymentRule,none);
 const changed=updateClient(a,0,{name:'QA Изменён'});assert.deepEqual(changed.prepaymentRule,none);assert.equal('prepaymentRule'in updateClient(changed,1,{prepaymentRule:null}),false);
 const sku=createCatalogItem({...itemInput,prepaymentRule:fixed});assert.deepEqual(sku.prepaymentRule,fixed);
 const later=updateCatalogItem(sku,0,{prepaymentRule:percent});assert.deepEqual(later.prepaymentRule,percent);assert.deepEqual(snapshotCatalogItem(sku,businessId).prepaymentRule,fixed);
 const order=createOrder({businessId,id:'order',clientId:a.id,clientSnapshot:snapshotClient(a,businessId),lines:[line(sku)]});assert.deepEqual(order.clientSnapshot?.prepaymentRule,none);assert.deepEqual(order.lines[0].catalogSnapshot?.prepaymentRule,fixed);assert.equal(order.payments.length,0);
 for(const bad of [{kind:'none',amount:0},{kind:'fixed',amount:0},{kind:'fixed',amount:-1},{kind:'fixed',amount:1.5},{kind:'fixed',amount:Number.MAX_SAFE_INTEGER+1},{kind:'fixed',amount:'500'},{kind:'percent',basisPoints:0},{kind:'percent',basisPoints:10001},{kind:'percent',basisPoints:1.5},{kind:'wrong'},[]]){
  assert.throws(()=>createClient({...cInput,prepaymentRule:bad as never}),/предоплат/i);
  assert.throws(()=>createCatalogItem({...itemInput,prepaymentRule:bad as never}),/предоплат/i);
  assert.throws(()=>createOrder({businessId,id:'bad',lines:[{...line(sku),catalogSnapshot:{...snapshotCatalogItem(sku,businessId),prepaymentRule:bad as never}}]}),/предоплат/i);
 }
});
test('directory rule receipts and historical source snapshots survive export, restore, edits and exact retries without modifying old receipt bytes',async()=>{
 const s=await openLocalStore(new IDBFactory(),'prepayment-rules');try{
  await s.updateState(w=>createWorkspace(w,businessId,'QA','universal'));
  const old=await s.createLocalClient({...cInput,id:'old'},'old'),oldArchive=await s.exportBackup(3);
  const a=await s.createLocalClient({...cInput,prepaymentRule:none},'client'),sku=await s.createLocalCatalogItem({...itemInput,prepaymentRule:fixed},'item');
  const input={businessId,id:'draft',clientId:a.id,clientSnapshot:snapshotClient(a,businessId),lines:[line(sku)]};const draft=await s.createLocalOrder(input,'draft');
  assert.deepEqual(draft.clientSnapshot?.prepaymentRule,none);assert.deepEqual(draft.lines[0].catalogSnapshot?.prepaymentRule,fixed);
  const before=await s.exportBackup(3);assert.equal(hasCostingReceipt(before.directoryOperations),false);assert.deepEqual(validateBackup(before),before);
  await assert.rejects(s.updateLocalClient({...cInput,name:'QA пропуск'},0,'omitted'),/предоплат/i);
  await assert.rejects(s.updateLocalCatalogItem({...itemInput,name:'QA пропуск'},0,'omitted-sku'),/предоплат/i);
  await assert.rejects(s.createLocalOrder({...input,id:'forged',lines:[{...line(sku),catalogSnapshot:{...snapshotCatalogItem(sku,businessId),prepaymentRule:percent}}]},'forged'),/измен|источник|запис/i);
  assert.deepEqual(await s.exportBackup(3),before);
  const changed=await s.updateLocalCatalogItem({...itemEdit(sku),prepaymentRule:percent},sku.revision,'change-item');
  const inherited=await s.updateLocalClient({...cInput,prepaymentRule:null},0,'inherit');
  assert.equal('prepaymentRule'in inherited,false);assert.deepEqual(changed.prepaymentRule,percent);
  assert.deepEqual(await s.createLocalOrder(input,'draft'),draft);assert.deepEqual(await s.readLocalClient('old'),old);
  const after=await s.exportBackup(3);assert.ok(oldArchive.directoryOperations.every(old=>after.directoryOperations.some(row=>JSON.stringify(row)===JSON.stringify(old))));assert.deepEqual(validateBackup(after),after);
  const restored=await openLocalStore(new IDBFactory(),'prepayment-rules-restore');try{await restored.restoreBackup(after,await restored.previewBackup(after));assert.deepEqual(await restored.readLocalOrder('draft'),draft);assert.deepEqual(await restored.readLocalCatalogItem('item'),changed);assert.deepEqual(await restored.readLocalClient('client'),inherited);}finally{restored.close();}
 }finally{s.close();}
});
test('non-prepayment table merge/replacement and applying a saved recipe cannot silently erase a configured rule or detach cost provenance',async()=>{
 const s=await openLocalStore(new IDBFactory(),'prepayment-import');try{
  await s.updateState(w=>createWorkspace(w,businessId,'QA','universal'));
  const item=await s.createLocalCatalogItem({...itemInput,kind:'recipe',prepaymentRule:fixed},'item');
  const q={quantityMilli:1000,unit:'piece'} as const;
  await s.saveLocalCosting({businessId,id:'recipe',revision:0,name:'QA',kind:'recipe',output:q,lines:[{id:'m',label:'QA',category:'packaging',consumed:q,rate:{kind:'manual',amount:200,basis:q}}],overhead:{kind:'fixed',amount:0},priceRule:{kind:'manual',unitPrice:1000}},null,'recipe');
  const applied=await s.applyLocalCostingToCatalog({businessId,generation:0,costingId:'recipe',costingRevision:0,catalogId:item.id,expectedRevision:0,opId:'apply'});
  assert.deepEqual(applied.prepaymentRule,fixed);const ref={costingId:'recipe',costingRevision:0};assert.deepEqual(await s.readLocalCatalogCosting(item.id,1),ref);
  const ruleEdit=await s.updateLocalCatalogItem({...itemEdit(applied),prepaymentRule:percent},1,'rule-edit');assert.equal(ruleEdit.revision,2);assert.deepEqual(await s.readLocalCatalogCosting(item.id,2),ref);
  const client=await s.createLocalClient({...cInput,prepaymentRule:none},'client'),snapshot=await s.readDirectorySnapshot('client');
  const preview=previewDirectoryImport(snapshot,[['Имя','Телефон'],['QA Другой','8000']],{kind:'client',delimiter:';',hasHeader:true,mapping:{name:0,phone:1},defaults:{}});
  const merged=prepareDirectoryMerge(preview,2,client.id),replaced=prepareDirectoryReplacement(preview,2,client.id);
  assert.deepEqual(merged.after.prepaymentRule,none);assert.deepEqual(replaced.after.prepaymentRule,none);
  assert.deepEqual(merged.command.input.prepaymentRule,none);assert.deepEqual(replaced.command.input.prepaymentRule,none);
  const mergePlan={snapshot,commands:[merged.command]};assert.deepEqual(await s.appendDirectoryImport(mergePlan),{count:1,replayed:false});assert.deepEqual((await s.readLocalClient(client.id))?.prepaymentRule,none);assert.deepEqual(await s.appendDirectoryImport(mergePlan),{count:1,replayed:true});
  const replacementSnapshot=await s.readDirectorySnapshot('client'),replacementPreview=previewDirectoryImport(replacementSnapshot,[['Имя','Телефон'],['QA Полная замена','9000']],{kind:'client',delimiter:';',hasHeader:true,mapping:{name:0,phone:1},defaults:{}});
  const replacement=prepareDirectoryReplacement(replacementPreview,2,client.id),replacePlan={snapshot:replacementSnapshot,commands:[replacement.command]},pin=await s.prepareDirectoryReplacementBackup(replacePlan);
  await s.appendDirectoryImport({...replacePlan,replacementBackup:pin});assert.deepEqual((await s.readLocalClient(client.id))?.prepaymentRule,none);
  const archive=await s.exportBackup(4);assert.deepEqual(validateBackup(archive),archive);assert.equal(hasCostingReceipt(archive.directoryOperations),true);
 }finally{s.close();}
});
