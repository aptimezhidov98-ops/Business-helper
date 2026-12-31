import {legacyExecutionFixture} from './legacy-execution-fixture.ts';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {IDBFactory} from 'fake-indexeddb';
import {openLocalStore,validateBackup,type FullBackupV3,type LocalStore} from '../apps/web/src/local-store.ts';
import * as workspace from '../packages/domain/src/workspace.ts';
import {createOrder,applyOrderCommand,orderSummary,type Order,type OrderAction} from '../packages/domain/src/orders.ts';
import {snapshotCatalogItem} from '../packages/domain/src/catalog.ts';
import * as view from '../apps/web/src/order-view.ts';
import {readFinanceReport} from '../apps/web/src/finance-view.ts';
import {createOrderStores} from '../apps/web/src/order-store.ts';
import {createDirectoryStores} from '../apps/web/src/directory-store.ts';
import {createStockStore} from '../apps/web/src/stock-store.ts';
import {createCostingStore} from '../apps/web/src/costing-store.ts';
const businessId='biz',db='order-stages',plain=(id:string)=>({businessId,id,title:id,lines:[{id:'a',label:'QA',unit:'piece' as const,quantityMilli:1000,unitPrice:1000,unitCost:500}]});
const command=(o:Order,opId:string,action:OrderAction)=>({businessId,orderId:o.id,opId,expectedRevision:o.revision,action});
const change=(o:Order,id:string,action:OrderAction)=>applyOrderCommand(o,command(o,id,action));
const dataWithoutStage=(o:Order)=>{const {revision,operations,workStage,...data}=o;return data;};

test('profile workflow presets are stable, old workspace bytes remain unchanged; rename, reorder and add without deleting references',()=>{
 const original=workspace.createWorkspace(workspace.initialState(),businessId,'QA','confectionery'),oldBytes=JSON.stringify(original);
 const workflow=workspace.orderWorkflow(original.workspace!);
 assert.equal(workflow.autoAssignFirst,true);
 assert.ok(workflow.stages.length>=3&&workflow.stages.some(s=>s.name==='Изготовление'));
 const repair=workspace.createWorkspace(workspace.initialState(),'repair','QA','repair');assert.ok(workspace.orderWorkflow(repair.workspace!).stages.some(s=>s.name.includes('Смета')));
 assert.notDeepEqual(workspace.orderWorkflow(repair.workspace!).stages,workflow.stages);
 assert.equal(JSON.stringify(workspace.validateSnapshot(original)),oldBytes);assert.ok(!('orderWorkflow'in original.workspace!));
 const renamed={...workflow.stages[0],name:'QA Переименован'},next={autoAssignFirst:false,boardGrouping:'status' as const,stages:[...workflow.stages.slice(1),renamed,{id:'custom',name:'QA Новый этап'}]};
 const configured=workspace.setOrderWorkflow(original,next);
 assert.deepEqual(workspace.orderWorkflow(configured.workspace!),next);assert.deepEqual(workspace.validateSnapshot(configured),configured);
 assert.equal(JSON.stringify(original),oldBytes);assert.deepEqual(workspace.orderWorkflow(workspace.setProfile(configured,'retail').workspace!),next);
 assert.throws(()=>workspace.setOrderWorkflow(configured,{...next,stages:next.stages.map((row,i)=>i===0?{...row,name:'QA Старый черновик'}:row)},workflow),/изменил/i);
 for(const bad of [{...next,boardGrouping:'invalid' as 'status'},{...next,stages:next.stages.slice(1)},{...next,stages:[...next.stages,{id:'custom',name:'Duplicate'}]},{...next,stages:[...next.stages,{id:'other',name:renamed.name.toUpperCase()}]},{...next,stages:[...next.stages,{id:'bad id',name:'Broken'}]}])assert.throws(()=>workspace.setOrderWorkflow(configured,bad),/этап|назван|идентификатор/i);
});

test('explicit work stage changes neither order status nor financial or physical facts; closed order stays in a terminal column',()=>{
 const workflow=workspace.orderWorkflow(workspace.createWorkspace(workspace.initialState(),businessId,'QA','confectionery').workspace!),stage=workflow.stages[1];
 const draft=createOrder(plain('draft')),selected=change(draft,'stage',{type:'set_work_stage',stage});
 assert.equal(selected.status,'draft');assert.deepEqual(selected.workStage,stage);assert.deepEqual(dataWithoutStage(selected),dataWithoutStage(draft));assert.deepEqual(orderSummary(selected),orderSummary(draft));
 const open=change(selected,'confirm',{type:'confirm'});assert.deepEqual(open.workStage,stage);
 const changed=change(open,'stage-next',{type:'set_work_stage',stage:workflow.stages[2]});assert.equal(changed.status,'confirmed');assert.deepEqual(orderSummary(changed),orderSummary(open));assert.deepEqual(dataWithoutStage(changed),dataWithoutStage(open));
 const closed=change(changed,'finish',{type:'fulfill_line',lineId:'a',quantityMilli:1000});assert.equal(closed.status,'completed');assert.deepEqual(closed.workStage,workflow.stages[2]);assert.throws(()=>change(closed,'bad-stage',{type:'set_work_stage',stage}),/закры|этап/i);
 const clear=change(changed,'clear-stage',{type:'set_work_stage',stage:null});assert.equal('workStage'in clear,false);
 const renamed={...workflow,stages:workflow.stages.map(s=>s.id===stage.id?{...s,name:'QA Переименование'}:s)};
 assert.equal(view.workStageCaption(selected,renamed),'QA Переименование');
 const oldProfile=workspace.orderWorkflow(workspace.createWorkspace(workspace.initialState(),'another','QA','repair').workspace!);assert.ok(view.workStageCaption(selected,oldProfile).includes(stage.name));
 const cards=[selected,{...clear,id:'clear'},{...closed,id:'closed'}],columns=view.workflowBoard(cards,'all','',renamed);
 assert.deepEqual(columns.flatMap(c=>c.orders.map(o=>o.id)).sort(),['clear','closed','draft']);assert.equal(columns.find(c=>c.orders.some(o=>o.id==='closed'))?.label,'Выполненные');
 assert.ok(columns.find(c=>c.orders.some(o=>o.id==='draft'))?.label==='QA Переименование');
});

test('current store attests stage identity and name, stale rename fails without writes, exact replay and coherent full/settings restore',async()=>{
 const factory=new IDBFactory(),s=await openLocalStore(factory,db),peer=await openLocalStore(factory,db);try{
  await s.updateState(w=>workspace.createWorkspace(w,businessId,'QA','confectionery'));
  const conf=workspace.orderWorkflow((await s.readState()).state.workspace!),stage=conf.stages[1];
  const item=await s.createLocalCatalogItem({businessId,id:'sku',name:'QA товар',kind:'product',unit:'piece',active:true,unitCost:500,priceRule:{kind:'manual',unitPrice:1000}},'sku');
  await s.applyLocalStock({businessId,catalogId:'sku',unit:'piece',opId:'open',expectedRevision:0,action:{type:'opening',quantityMilli:3000}});
  const draft=await s.createLocalOrder({businessId,id:'one',lines:[{id:'a',label:item.name,unit:'piece',quantityMilli:1000,unitPrice:1000,unitCost:500,catalogSnapshot:snapshotCatalogItem(item,businessId)}]},'order');
  const open=await s.applyLocalOrder(command(draft,'confirm',{type:'confirm'})),before=await s.exportBackup(3),finance=await readFinanceReport(s,businessId),stock=await s.readLocalStock('sku');
  const op=command(open,'select-stage',{type:'set_work_stage',stage});
  const [a,b]=await Promise.all([s.applyLocalOrder(op),peer.applyLocalOrder(op)]);assert.deepEqual(a,b);assert.deepEqual(a.workStage,stage);assert.deepEqual(dataWithoutStage(a),dataWithoutStage(open));
  assert.deepEqual(await s.readLocalStock('sku'),stock);assert.deepEqual(await readFinanceReport(s,businessId),finance);
  const oldSettings=await s.exportBackup(),renamed={...stage,name:'QA Новый заголовок'},config={...conf,stages:conf.stages.map(x=>x.id===stage.id?renamed:x)};
  await s.updateState(w=>workspace.setOrderWorkflow(w,config));const current=await s.exportBackup(3);
  assert.deepEqual(await s.applyLocalOrder(op),a);assert.deepEqual(await s.exportBackup(3),current);
  for(const wrong of [{id:stage.id,name:stage.name},{id:'missing',name:'QA Чужой этап'}]){await assert.rejects(s.applyLocalOrder(command(a,'stale-'+wrong.id,{type:'set_work_stage',stage:wrong})),/этап|измен/i);assert.deepEqual(await s.exportBackup(3),current);}
  const chosen=await s.applyLocalOrder(command(a,'new-stage',{type:'set_work_stage',stage:renamed}));assert.deepEqual(chosen.workStage,renamed);
  const archive=await s.exportBackup(3);assert.deepEqual(validateBackup(archive),archive);assert.deepEqual(archive.stockLedgers,before.stockLedgers);assert.deepEqual(archive.directoryRecords,before.directoryRecords);assert.deepEqual(await readFinanceReport(s,businessId),finance);
  const restored=await openLocalStore(new IDBFactory(),db);try{
   await restored.restoreBackup(archive,await restored.previewBackup(archive));assert.deepEqual(await restored.readLocalOrder('one'),chosen);assert.deepEqual(workspace.orderWorkflow((await restored.readState()).state.workspace!),config);
   const otherProfile={...oldSettings,state:workspace.setProfile(oldSettings.state,'repair')};await restored.restoreBackup(otherProfile,(await restored.readState()).revision);
   const retained=(await restored.readLocalOrder('one'))!;assert.deepEqual(retained.workStage,renamed);assert.ok(view.workStageCaption(retained,workspace.orderWorkflow((await restored.readState()).state.workspace!)).includes(renamed.name));assert.deepEqual(await restored.readLocalStock('sku'),stock);
  }finally{restored.close();}
 }finally{s.close();peer.close();}
});

async function rawV9(factory:IDBFactory,name:string,old:FullBackupV3){
 return new Promise<IDBDatabase>((ok,no)=>{
  const r=factory.open(name,9);r.onupgradeneeded=()=>{
   const base=r.result,tx=r.transaction!,store=base.createObjectStore('workspace_state');store.put({revision:old.revision,state:old.state},'current');
   if(old.draft)store.put(old.draft,'setup_draft');
   for(const j of old.journal)store.put(j,'journal:'+String(j.revision).padStart(16,'0'));
   createOrderStores(base);createDirectoryStores(base);createStockStore(base);createCostingStore(base);
   for(const [name,rows] of [['orders',old.orders],['order_operations',old.orderOperations],['directory_records',old.directoryRecords],['directory_operations',old.directoryOperations],['stock_ledgers',old.stockLedgers]] as const)for(const row of rows)tx.objectStore(name).put(row);
  };r.onsuccess=()=>ok(r.result);r.onerror=()=>no(r.error);
 });
}
const rawOpen=(f:IDBFactory,name:string,version?:number)=>new Promise<IDBDatabase>((ok,no)=>{const r=version===undefined?f.open(name):f.open(name,version);r.onsuccess=()=>ok(r.result);r.onerror=()=>no(r.error);});
const snapshot=(base:IDBDatabase)=>new Promise<unknown[]>((ok,no)=>{const names=Array.from(base.objectStoreNames),tx=base.transaction(names),gets=names.map(name=>tx.objectStore(name).getAll());tx.oncomplete=()=>ok(gets.map(g=>g.result));tx.onabort=()=>no(tx.error);});
test('V9 closed archive history upgrades to V13 with identical old archive bytes, blocked obsolete writer and no new object stores',async()=>{
 const s=await openLocalStore(new IDBFactory(),db);await s.updateState(w=>workspace.createWorkspace(w,businessId,'QA','universal'));
 const sale=await s.completeLocalQuickSale(plain('sale'),'sale',1000);await s.applyLocalOrder(command(sale,'archive',{type:'set_archived',archived:true}));const draft=await s.createLocalOrder(plain('draft'),'draft'),before=legacyExecutionFixture(await s.exportBackup(7),3);s.close();
 const target=new IDBFactory(),old=await rawV9(target,'upgrade',before),names=Array.from(old.objectStoreNames),rows=await snapshot(old);
 try{await assert.rejects(openLocalStore(target,'upgrade'),/заблокировано/i);}finally{old.close();}
 await new Promise(resolve=>setTimeout(resolve,0));const accepted=await openLocalStore(target,'upgrade');
 try{const raw=await rawOpen(target,'upgrade');try{assert.equal(raw.version,26);const currentNames=Array.from(raw.objectStoreNames),currentRows=await snapshot(raw);assert.deepEqual(currentNames.filter(n=>n!=='saved_documents'&&n!=='cash_movements'&&n!=='purchase_plan_versions'&&n!=='bonus_movements'),names);assert.deepEqual(currentRows.filter((_,i)=>currentNames[i]!=='saved_documents'&&currentNames[i]!=='cash_movements'&&currentNames[i]!=='purchase_plan_versions'&&currentNames[i]!=='bonus_movements'),rows);assert.deepEqual(currentRows[currentNames.indexOf('saved_documents')],[]);assert.deepEqual(currentRows[currentNames.indexOf('cash_movements')],[]);assert.deepEqual(currentRows[currentNames.indexOf('purchase_plan_versions')],[]);assert.deepEqual(currentRows[currentNames.indexOf('bonus_movements')],[]);}finally{raw.close();}
  await assert.rejects(rawOpen(target,'upgrade',9),/version/i);assert.equal(JSON.stringify(await accepted.exportBackup(3)),JSON.stringify(before));assert.equal((await accepted.readLocalOrder('sale'))?.archived,true);
  const stage=workspace.orderWorkflow((await accepted.readState()).state.workspace!).stages[0];assert.deepEqual((await accepted.applyLocalOrder(command(draft,'stage',{type:'set_work_stage',stage}))).workStage,stage);
  const rollback=await rawV9(new IDBFactory(),'rollback',before);try{assert.equal(rollback.version,9);assert.deepEqual(await snapshot(rollback),rows);}finally{rollback.close();}
 }finally{accepted.close();}
});

test('explicit initial stage is part of revision-zero creation receipt, stale choices fail and quick sale never creates an active stage',async()=>{
 const s=await openLocalStore(new IDBFactory(),db);try{
  await s.updateState(w=>workspace.createWorkspace(w,businessId,'QA','universal'));
  const conf=workspace.orderWorkflow((await s.readState()).state.workspace!),stage=conf.stages[0],input={...plain('initial'),workStage:stage};
  const old=await s.createLocalOrder(plain('old'),'old'),oldArchive=await s.exportBackup(3);
  assert.equal('workStage'in old,false);
  const draft=await s.createLocalOrder(input,'create-initial');assert.deepEqual(draft.workStage,stage);assert.equal(draft.revision,0);assert.deepEqual(draft.operations,[]);
  const archive=await s.exportBackup(3);assert.equal(archive.orderOperations.length,oldArchive.orderOperations.length+1);assert.ok(oldArchive.orderOperations.every(row=>archive.orderOperations.some(other=>JSON.stringify(other)===JSON.stringify(row))));assert.deepEqual(validateBackup(archive),archive);
  assert.deepEqual(await s.createLocalOrder(input,'create-initial'),draft);
  const renamed={...stage,name:'QA Другой'},next={...conf,stages:[renamed,...conf.stages.slice(1)]};await s.updateState(w=>workspace.setOrderWorkflow(w,next));
  const before=await s.exportBackup(3);assert.deepEqual(await s.createLocalOrder(input,'create-initial'),draft);assert.deepEqual(await s.exportBackup(3),before);
  await assert.rejects(s.createLocalOrder({...plain('stale'),workStage:stage},'stale'),/этап|измен/i);await assert.rejects(s.createLocalOrder({...input,workStage:renamed},'create-initial'),/операц|данн/i);
  await assert.rejects(s.completeLocalQuickSale({...plain('quick'),workStage:renamed},'quick',1000),/этап|продаж/i);assert.deepEqual(await s.exportBackup(3),before);
  const current=await s.createLocalOrder({...plain('current'),workStage:renamed},'current');assert.deepEqual(current.workStage,renamed);
  const repeated=view.repeatOrderForm(draft,businessId,[],[]);assert.ok(!repeated.form.workStage);assert.notEqual(repeated.form.id,draft.id);
  const restored=await openLocalStore(new IDBFactory(),db);try{const backup=await s.exportBackup(3);await restored.restoreBackup(backup,await restored.previewBackup(backup));assert.deepEqual(await restored.readLocalOrder('initial'),draft);assert.deepEqual(await restored.readLocalOrder('current'),current);}finally{restored.close();}
 }finally{s.close();}
});

test('automatic initial stage is conditionally attested in the creation transaction; reorder and disable reject stale defaults, exact replay still works',async()=>{
 const factory=new IDBFactory(),s=await openLocalStore(factory,db),peer=await openLocalStore(factory,db);try{
  await s.updateState(w=>workspace.createWorkspace(w,businessId,'QA','universal'));
  const conf=workspace.orderWorkflow((await s.readState()).state.workspace!),first=conf.stages[0],second=conf.stages[1];
  const old=await s.createLocalOrder(plain('old'),'old');
  const input={...plain('initial'),workStage:first};
  const created=await s.createLocalOrder(input,'create-first',first);
  const reordered={...conf,stages:[second,first,...conf.stages.slice(2)]};await peer.updateState(w=>workspace.setOrderWorkflow(w,reordered));
  const before=await s.exportBackup(3);
  assert.deepEqual(await s.createLocalOrder(input,'create-first',first),created);
  await assert.rejects(s.createLocalOrder({...plain('stale'),workStage:first},'stale',first),/этап|измен/i);
  await assert.rejects(s.createLocalOrder({...plain('mismatch'),workStage:first},'mismatch',second),/этап|измен/i);
  assert.deepEqual(await s.exportBackup(3),before);
  const manual=await s.createLocalOrder({...plain('explicit'),workStage:first},'explicit');assert.deepEqual(manual.workStage,first);
  const current=await s.createLocalOrder({...plain('current'),workStage:second},'current',second);assert.deepEqual(current.workStage,second);
  await peer.updateState(w=>workspace.setOrderWorkflow(w,{...reordered,autoAssignFirst:false}));
  const disabled=await s.exportBackup(3);await assert.rejects(s.createLocalOrder({...plain('stale-disable'),workStage:second},'stale-disable',second),/этап|измен/i);assert.deepEqual(await s.exportBackup(3),disabled);
  const noStage=await s.createLocalOrder({...plain('disabled'),workStage:null},'disabled',null);assert.equal('workStage'in noStage,false);
  await peer.updateState(w=>workspace.setOrderWorkflow(w,reordered));const enabled=await s.exportBackup(3);
  await assert.rejects(s.createLocalOrder({...plain('stale-enable'),workStage:null},'stale-enable',null),/этап|измен/i);
  assert.deepEqual(await s.createLocalOrder({...plain('disabled'),workStage:null},'disabled',null),noStage);assert.deepEqual(await s.exportBackup(3),enabled);
  assert.deepEqual(await s.readLocalOrder('old'),old);assert.equal('workStage'in old,false);
 }finally{s.close();peer.close();}
});
