import {approveMaterialPlan} from '../apps/web/src/material-order.ts';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {IDBFactory} from 'fake-indexeddb';
import {openLocalStore,validateBackup} from '../apps/web/src/local-store.ts';
import {createWorkspace,initialState} from '../packages/domain/src/workspace.ts';
import type {CostingInput} from '../packages/domain/src/costing.ts';
import {snapshotCatalogItem,type CatalogInput,type CatalogItem} from '../packages/domain/src/catalog.ts';
const base={businessId:'biz',id:'cake',name:'Торт',kind:'recipe',unit:'piece',active:true,unitCost:500,priceRule:{kind:'manual',unitPrice:900}} as const;
const q={quantityMilli:1000,unit:'piece'} as const;
const recipe=(revision=0,patch:Partial<CostingInput>={}):CostingInput=>({businessId:'biz',id:'r',revision,name:'Расчёт',kind:'recipe',output:q,lines:[{id:'one',label:'Коробка',category:'packaging',consumed:q,rate:{kind:'manual',amount:200,basis:q}}],overhead:{kind:'fixed',amount:0},priceRule:{kind:'markup',basisPoints:5000},...patch});
const command={businessId:'biz',generation:0,costingId:'r',costingRevision:0,catalogId:'cake',expectedRevision:0,opId:'apply'};
const ref={costingId:'r',costingRevision:0};
async function setup(patch:Partial<CostingInput>={}){const f=new IDBFactory(),s=await openLocalStore(f,'apply');await s.updateState(()=>createWorkspace(initialState(),'biz','QA','universal'));await s.createLocalCatalogItem(base,'create');const calc=await s.saveLocalCosting(recipe(0,patch),null,'recipe0');return {s,f,calc};}
function edit(item:CatalogItem,patch:Partial<CatalogInput>={}):Required<CatalogInput>{const {revision:_,unitPrice:__,...input}=item;return {...input,...patch};}
test('explicit application copies saved values, keeps other stores intact, and returns original revision on exact retry',async()=>{
 const {s}=await setup();const before=await s.exportBackup(4);const saved=await s.applyLocalCostingToCatalog(command);
 assert.equal(saved.unitCost,200);assert.equal(saved.unitPrice,300);assert.deepEqual(saved.priceRule,{kind:'markup',basisPoints:5000});assert.equal(saved.name,'Торт');assert.equal(saved.revision,1);assert.deepEqual(await s.readLocalCatalogCosting('cake',1),ref);
 const after=await s.exportBackup(4);assert.deepEqual(after.costingVersions,before.costingVersions);assert.deepEqual(after.stockLedgers,before.stockLedgers);assert.deepEqual(after.orders,before.orders);assert.equal(after.directoryOperations.length,before.directoryOperations.length+1);
 await s.updateLocalCatalogItem(edit(saved,{name:'Иное имя'}),1,'rename');await s.saveLocalCosting(recipe(1),0,'r1');assert.deepEqual(await s.applyLocalCostingToCatalog(command),saved);
 for(const patch of [{catalogId:'other'},{costingRevision:1},{expectedRevision:1},{opId:'create'}])await assert.rejects(s.applyLocalCostingToCatalog({...command,...patch}));
 s.close();
});
test('new kit allows unknown costs, including independent known manual price, and rejects altered creation intent',async()=>{
 for(const rule of [{kind:'manual',unitPrice:900},{kind:'fixed_profit',profit:100}] as const){const {s}=await setup({kind:'kit',overhead:{kind:'fixed',amount:null},priceRule:rule});
 const newCmd={...command,catalogId:'kit',expectedRevision:null,newName:'Набор'};const item=await s.applyLocalCostingToCatalog(newCmd);assert.equal(item.unitCost,null);assert.equal(item.unitPrice,rule.kind==='manual'?900:null);assert.equal(item.kind,'kit');assert.equal(item.revision,0);assert.deepEqual(item.priceRule,rule);assert.deepEqual(await s.applyLocalCostingToCatalog(newCmd),item);await assert.rejects(s.applyLocalCostingToCatalog({...newCmd,newName:'Другой набор'}));s.close();}
});
test('binding survives rename/active toggle; real rule change detaches even if equal price and reverted; archive links are validated',async()=>{
 const {s}=await setup();let item=await s.applyLocalCostingToCatalog(command);
 item=await s.updateLocalCatalogItem(edit(item,{active:false,name:'Скрытый тортик'}),1,'hide');assert.deepEqual(await s.readLocalCatalogCosting('cake',2),ref);
 item=await s.updateLocalCatalogItem(edit(item,{priceRule:{kind:'manual',unitPrice:300}}),2,'detach');item=await s.updateLocalCatalogItem(edit(item,{priceRule:{kind:'markup',basisPoints:5000}}),3,'revert');assert.equal(await s.readLocalCatalogCosting('cake',4),null);assert.deepEqual(await s.readLocalCatalogCosting('cake',1),ref);
 const a=await s.exportBackup(4);const restore=await openLocalStore(new IDBFactory(),'copy');await restore.restoreBackup(a,await restore.previewBackup(a));assert.deepEqual(await restore.readLocalCatalogCosting('cake',2),ref);
 function alter(fn:(row:unknown[])=>void){return {...a,directoryOperations:a.directoryOperations.map(raw=>{const x=raw as {opId:string;fingerprint:string};if(x.opId!=='apply')return x;const row=JSON.parse(x.fingerprint);fn(row);return {...x,fingerprint:JSON.stringify(row)};})};}
 for(const bad of [alter(r=>{r[11]=['costing_apply_v1','no',0];}),alter(r=>{r[11]=['costing_apply_v1','r',1];}),alter(r=>{r[8]=400;r[9]=600;}),alter(r=>{r[6]='kg';})])assert.throws(()=>validateBackup(bad));
 const {costingVersions:_,...v3}=a;assert.throws(()=>validateBackup({...v3,formatVersion:3}));s.close();restore.close();
});
test('stale versions, restore generation, inactive/mismatched target and changed ingredient never write; two tabs race once; aborted receipt rolls back',async()=>{
 const {s,f}=await setup();const peer=await openLocalStore(f,'apply');const src=await s.createLocalCatalogItem({...base,id:'src',kind:'product'},'src-create');
 await s.saveLocalCosting(recipe(1,{lines:[{id:'line',label:'Источник',category:'material',consumed:q,rate:{kind:'catalog',item:src}}]}),0,'save1');
 await s.createLocalCatalogItem({...base,id:'kg',unit:'kg'},'kg');await s.createLocalCatalogItem({...base,id:'off',active:false},'off');
 const current={...command,costingRevision:1};const before=await s.exportBackup(4);
 for(const cmd of [command,{...current,businessId:'elsewhere'},{...current,generation:1},{...current,expectedRevision:1},{...current,catalogId:'off'},{...current,catalogId:'kg'},{...current,catalogId:'src'}])await assert.rejects(s.applyLocalCostingToCatalog(cmd));assert.deepEqual(await s.exportBackup(4),before);
 const raw=await new Promise<IDBDatabase>((ok,no)=>{const r=f.open('apply');r.onsuccess=()=>ok(r.result);r.onerror=()=>no(r.error);});const proto=Object.getPrototypeOf(raw.transaction('directory_operations').objectStore('directory_operations')) as IDBObjectStore,add=proto.add;
 proto.add=function(...args:Parameters<IDBObjectStore['add']>){const r=add.apply(this,args);if(this.name==='directory_operations')this.transaction.abort();return r;};try{await assert.rejects(s.applyLocalCostingToCatalog(current));}finally{proto.add=add;raw.close();}assert.deepEqual(await s.exportBackup(4),before);
 const race=await Promise.allSettled([s.applyLocalCostingToCatalog(current),peer.applyLocalCostingToCatalog({...current,opId:'other'})]);assert.equal(race.filter(r=>r.status==='fulfilled').length,1);await s.updateLocalCatalogItem(edit(src,{unitCost:333}),0,'advance');const changed=await s.exportBackup(4);
 await assert.rejects(s.applyLocalCostingToCatalog({...current,expectedRevision:1,opId:'later'}),/источник/i);assert.deepEqual(await s.exportBackup(4),changed);
 await s.restoreBackup(changed,await s.previewBackup(changed));await assert.rejects(s.applyLocalCostingToCatalog(current),/восстановлен|обновите/i);await assert.rejects(peer.applyLocalCostingToCatalog(current));s.close();peer.close();
});
test('preview never writes; explicit application clears known cost only on confirmation, invalidates a prior replacement, and an import can detach',async()=>{
 const {s}=await setup({overhead:{kind:'fixed',amount:null},priceRule:{kind:'fixed_profit',profit:100}});
 const before=await s.exportBackup(4);const plan={snapshot:await s.readDirectorySnapshot('catalog'),commands:[{kind:'catalog' as const,input:{...base,name:'Импорт'},expectedRevision:0,opId:'imp',replace:true as const}]};
 const pin=await s.prepareDirectoryReplacementBackup(plan);
 const view=await s.previewLocalCostingApplication(command);assert.equal(view.before?.unitCost,500);assert.equal(view.after.unitCost,null);assert.equal(view.after.unitPrice,null);assert.deepEqual(await s.exportBackup(4),before);
 const item=await s.applyLocalCostingToCatalog(command);assert.deepEqual(item,view.after);await assert.rejects(s.appendDirectoryImport({...plan,replacementBackup:pin}));assert.deepEqual(await s.readRestoreReserve(),before);
 const importPlan={snapshot:await s.readDirectorySnapshot('catalog'),commands:[{kind:'catalog' as const,input:edit(item,{unitCost:500}),expectedRevision:1,opId:'rep2',replace:true as const}]};
 const fresh=await s.prepareDirectoryReplacementBackup(importPlan);await s.appendDirectoryImport({...importPlan,replacementBackup:fresh});assert.equal(await s.readLocalCatalogCosting('cake',2),null);assert.deepEqual(await s.readLocalCatalogCosting('cake',1),ref);s.close();
});
test('existing V6 archive and writer: V7 retires connection, retains original rows/reserve, old binary cannot reopen',async()=>{
 const {s}=await setup(),v=await s.exportBackup(4);s.close();const f=new IDBFactory(),raw=f.open('compat',6);
 const {createOrderStores}=await import('../apps/web/src/order-store.ts'),{createDirectoryStores}=await import('../apps/web/src/directory-store.ts'),{createStockStore}=await import('../apps/web/src/stock-store.ts'),{createCostingStore}=await import('../apps/web/src/costing-store.ts');
 raw.onupgradeneeded=()=>{const db=raw.result,ws=db.createObjectStore('workspace_state'),tx=raw.transaction!;createOrderStores(db);createDirectoryStores(db);createStockStore(db);createCostingStore(db);
  ws.add({state:v.state,revision:v.revision},'current');ws.add(v,'restore_reserve');for(const j of v.journal)ws.add(j,'journal:'+String(j.revision).padStart(16,'0'));
  for(const [name,rows] of [['directory_records',v.directoryRecords],['directory_operations',v.directoryOperations],['costing_versions',v.costingVersions]] as const)for(const r of rows)tx.objectStore(name).add(r);};
 const old=await new Promise<IDBDatabase>((ok,no)=>{raw.onsuccess=()=>ok(raw.result);raw.onerror=()=>no(raw.error);});let retired=false;old.onversionchange=()=>{retired=true;old.close();};const upgraded=await openLocalStore(f,'compat');assert.equal(retired,true);assert.throws(()=>old.transaction('workspace_state','readwrite'));assert.deepEqual(await upgraded.exportBackup(4),v);assert.deepEqual(await upgraded.readRestoreReserve(),v);
 await upgraded.applyLocalCostingToCatalog(command);const stale=f.open('compat',6);await assert.rejects(new Promise((ok,no)=>{stale.onsuccess=()=>ok(stale.result);stale.onerror=()=>no(stale.error);}),/version/i);upgraded.close();
});
test('bound catalogue application over full archive byte cap is rejected before either write',async()=>{
 const {s}=await setup();const v=await s.exportBackup(4);s.close();const client={businessId:'biz',id:'c',revision:1,name:'QA',phone:null,contact:null,note:null};
 const padded=(note:string)=>({...v,directoryRecords:[...v.directoryRecords,{businessId:'biz',kind:'client',entityId:'c',operationKeys:['biz:c0','biz:c1'],record:client}],directoryOperations:[...v.directoryOperations,...[note,null].map((n,i)=>({businessId:'biz',kind:'client',entityId:'c',opId:'c'+i,revision:i,fingerprint:JSON.stringify(['client','biz','c',i,'QA',null,null,n])}))]});
 const capacity=16*1024*1024-90-Buffer.byteLength(JSON.stringify(padded('')));const a=padded('x'.repeat(capacity));assert.equal(validateBackup(a).formatVersion,4);const target=await openLocalStore(new IDBFactory(),'cap');
 await target.restoreBackup(a,await target.previewBackup(a));const gen=(await target.readDirectorySnapshot('catalog')).generation;const initial=await target.exportBackup(4);await assert.rejects(target.applyLocalCostingToCatalog({...command,generation:gen}),/предел/i);assert.deepEqual(await target.exportBackup(4),initial);target.close();
});
test('removing the only saved calculation from raw data never enables the legacy stockless order fallback',async()=>{
 const {s,f}=await setup();await s.applyLocalCostingToCatalog(command);const order=await s.createLocalOrder({businessId:'biz',id:'legacy',title:'Старый заказ',lines:[{id:'one',label:'QA',unit:'piece',quantityMilli:1000,unitPrice:500,unitCost:null}]},'draft');
 const raw=await new Promise<IDBDatabase>((ok,no)=>{const r=f.open('apply');r.onsuccess=()=>ok(r.result);r.onerror=()=>no(r.error);});const tx=raw.transaction('costing_versions','readwrite');tx.objectStore('costing_versions').clear();await new Promise<void>((ok,no)=>{tx.oncomplete=()=>ok();tx.onabort=()=>no(tx.error);});
 await assert.rejects(s.readLocalOrderStockSnapshot(order.id));await assert.rejects(s.applyLocalOrder({businessId:'biz',orderId:'legacy',opId:'confirm',expectedRevision:order.revision,action:{type:'confirm'}}));assert.deepEqual(await s.readLocalOrder('legacy'),order);raw.close();s.close();
});
test('a later explicit application on one card cannot rewind the same saved calculation even across detachment, another recipe and arbitrary receipt order',async()=>{
 const {s}=await setup();let item=await s.applyLocalCostingToCatalog({...command,opId:'z-first'});
 await s.saveLocalCosting(recipe(1,{name:'Другая версия без изменения цены'}),0,'r1');
 // Detach, then apply another calculation. Neither breaks chronology for the first recipe.
 item=await s.updateLocalCatalogItem(edit(item,{priceRule:{kind:'manual',unitPrice:300}}),1,'detach');
 await s.saveLocalCosting(recipe(0,{id:'different'}),null,'other-r');
 item=await s.applyLocalCostingToCatalog({...command,expectedRevision:2,costingId:'different',opId:'other-calc'});
 item=await s.applyLocalCostingToCatalog({...command,costingRevision:1,expectedRevision:3,opId:'a-last'});
 // Applying the same latest version repeatedly is legitimate; not a strictly increasing rule.
 item=await s.applyLocalCostingToCatalog({...command,costingRevision:1,expectedRevision:4,opId:'repeat'});
 // No chronology can be inferred between distinct catalogue cards: applying R@0 before R@1 may have happened there.
 const a=await s.exportBackup(4), shuffled={...a,directoryOperations:[...a.directoryOperations].reverse()};
 assert.equal(validateBackup(a).formatVersion,4);assert.equal(validateBackup(shuffled).formatVersion,4);
 assert.deepEqual(await s.readLocalCatalogCosting('cake',1),{costingId:'r',costingRevision:0});
 assert.deepEqual(await s.readLocalCatalogCosting('cake',4),{costingId:'r',costingRevision:1});
 await assert.rejects(s.applyLocalCostingToCatalog({...command,expectedRevision:5,opId:'stale'}),/Версия расчёта/);
 const forged={...a,directoryOperations:a.directoryOperations.map(raw=>{const x=raw as {opId:string;fingerprint:string};if(x.opId!=='z-first'&&x.opId!=='a-last')return x;const row=JSON.parse(x.fingerprint);row[11][2]=x.opId==='z-first'?1:0;return {...x,fingerprint:JSON.stringify(row)};})};
 const current=await s.previewBackup(a);
 assert.throws(()=>validateBackup(forged));
 await assert.rejects(s.previewBackup(forged));
 await assert.rejects(s.restoreBackup(forged,current));
 assert.deepEqual(await s.exportBackup(4),a);s.close();
});
test('historical valid independent cards need not share the highest recipe revision, and current recipe may replace a detached card',async()=>{
 const {s}=await setup();await s.applyLocalCostingToCatalog({...command,catalogId:'other',expectedRevision:null,newName:'Другая карточка',opId:'other-create'});
 await s.saveLocalCosting(recipe(1),0,'r1');let item=await s.applyLocalCostingToCatalog({...command,costingRevision:1});
 item=await s.updateLocalCatalogItem(edit(item,{unitCost:500}),1,'detach');
 item=await s.applyLocalCostingToCatalog({...command,costingRevision:1,expectedRevision:2,opId:'reattach'});
 const backup=await s.exportBackup(4),restored=await openLocalStore(new IDBFactory(),'copy');
 await restored.restoreBackup(backup,await restored.previewBackup(backup));
 assert.deepEqual(await restored.readLocalCatalogCosting('other',0),{costingId:'r',costingRevision:0});assert.deepEqual(await restored.readLocalCatalogCosting('cake',3),{costingId:'r',costingRevision:1});
 restored.close();s.close();
});

test('order reads its exact applied recipe through immutable catalogue revision, never latest; historical rename/detach/reselect and restored copies preserve provenance',async()=>{
 const {s,calc}=await setup();
 const line=(item:CatalogItem,id='linked')=>({id,label:item.name,unit:item.unit,quantityMilli:1000,unitPrice:999,unitCost:444,catalogSnapshot:snapshotCatalogItem(item,'biz')});
 const create=async(id:string,item:CatalogItem)=>s.createLocalOrder({businessId:'biz',id,title:id,lines:[line(item),{id:'manual',label:item.name,unit:'piece',quantityMilli:1000,unitPrice:999,unitCost:444}]},'create-'+id);
 const old=await create('before',(await s.readLocalCatalogItem('cake'))!);
 let item=await s.applyLocalCostingToCatalog(command);
 const draft=await create('draft',item),fixed=await create('confirmed',item);
 const proposal=(await s.readLocalOrderStockSnapshot(fixed.id))!.materialProposal!;await s.applyLocalOrder({businessId:'biz',orderId:fixed.id,opId:'confirm',expectedRevision:0,action:{type:'confirm',materialPlan:approveMaterialPlan(proposal,new Map())}});
 const fixedOrder=await s.readLocalOrder(fixed.id),newCalc=await s.saveLocalCosting(recipe(1,{name:'Новая версия',overhead:{kind:'fixed',amount:100}}),0,'r1');
 item=await s.updateLocalCatalogItem(edit(item,{name:'Новое имя карточки'}),1,'rename');
 const renamed=await create('renamed',item);
 item=await s.updateLocalCatalogItem(edit(item,{priceRule:{kind:'manual',unitPrice:300}}),2,'detach');
 item=await s.updateLocalCatalogItem(edit(item,{priceRule:{kind:'markup',basisPoints:5000}}),3,'revert');
 const detached=await create('detached',item);
 item=await s.applyLocalCostingToCatalog({...command,costingRevision:1,expectedRevision:4,opId:'apply-v1'});
 const live=await create('latest',item);
 const before=await s.exportBackup(4);
 const read=async(id:string,source:typeof s=s)=>(await source.readLocalOrderStockSnapshot(id))!.costingSources;
 assert.deepEqual(await read(old.id),[]);assert.deepEqual(await read(draft.id),[{lineId:'linked',snapshot:calc}]);assert.deepEqual(await read(fixed.id),[{lineId:'linked',snapshot:calc}]);assert.deepEqual(await read(renamed.id),[{lineId:'linked',snapshot:calc}]);assert.deepEqual(await read(detached.id),[]);assert.deepEqual(await read(live.id),[{lineId:'linked',snapshot:newCalc}]);
 assert.deepEqual(await s.exportBackup(4),before);assert.deepEqual(await s.readLocalOrder(fixed.id),fixedOrder);assert.equal(fixedOrder?.lines[0].unitPrice,999);assert.equal(fixedOrder?.lines[0].unitCost,444);
 const action={type:'replace_draft' as const,title:draft.title,notes:draft.notes,dueDate:draft.dueDate,clientId:draft.clientId,lines:[line(item)]};
 await s.applyLocalOrder({businessId:'biz',orderId:draft.id,opId:'select-new',expectedRevision:0,action});
 assert.deepEqual(await read(draft.id),[{lineId:'linked',snapshot:newCalc}]);await s.applyLocalOrder({businessId:'biz',orderId:draft.id,opId:'detach-line',expectedRevision:1,action:{...action,lines:[{...action.lines[0],catalogSnapshot:null}]}});
 assert.deepEqual(await read(draft.id),[]);assert.deepEqual(await read(fixed.id),[{lineId:'linked',snapshot:calc}]);
 const backup=await s.exportBackup(4),copy=await openLocalStore(new IDBFactory(),'copy');await copy.restoreBackup(backup,await copy.previewBackup(backup));assert.deepEqual(await read(fixed.id,copy),[{lineId:'linked',snapshot:calc}]);assert.deepEqual(await read(renamed.id,copy),[{lineId:'linked',snapshot:calc}]);assert.deepEqual(await read(live.id,copy),[{lineId:'linked',snapshot:newCalc}]);assert.deepEqual(await read(detached.id,copy),[]);
 assert.deepEqual(await copy.readLocalOrder(fixed.id),fixedOrder);assert.deepEqual((await copy.exportBackup(4)).stockLedgers,before.stockLedgers);copy.close();s.close();
});
