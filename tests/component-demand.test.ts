import {test} from 'node:test';
import assert from 'node:assert/strict';
import {IDBFactory} from 'fake-indexeddb';
import {openLocalStore,type LocalStore} from '../apps/web/src/local-store.ts';
import {createWorkspace,initialState} from '../packages/domain/src/workspace.ts';
import {snapshotCatalogItem,type CatalogItem,type CatalogInput} from '../packages/domain/src/catalog.ts';
import type {CostingInput,CostingLineInput} from '../packages/domain/src/costing.ts';
import {approveMaterialPlan} from '../apps/web/src/material-order.ts';
import {draftComponentDemand} from '../apps/web/src/component-demand.ts';
import type {Unit} from '../packages/domain/src/orders.ts';
const businessId='biz',q=(quantityMilli:number,unit:Unit='piece')=>({quantityMilli,unit}),base=(id:string,unit:Unit='kg'):Required<CatalogInput>=>({businessId,id,name:id,kind:'product',unit,active:true,unitCost:null,priceRule:{kind:'manual',unitPrice:null}});
const ingredient=(id:string,item:CatalogItem,amount:number,unit=item.unit,category:CostingLineInput['category']='material'):CostingLineInput=>({id,label:id,category,consumed:q(amount,unit),rate:{kind:'catalog',item}});
const manual=(id:string,amount:number,unit:Unit,category:CostingLineInput['category']='packaging'):CostingLineInput=>({id,label:id,category,consumed:q(amount,unit),rate:{kind:'manual',amount:null,basis:q(1000,unit)}});
function recipe(id:string,kind:'recipe'|'kit',output:ReturnType<typeof q>,lines:CostingLineInput[]):CostingInput{return {businessId,id,revision:0,name:id,kind,output,lines,overhead:{kind:'fixed',amount:null},priceRule:{kind:'manual',unitPrice:null}};}
async function initialize(f=new IDBFactory()){const s=await openLocalStore(f,'component-demand');await s.updateState(()=>createWorkspace(initialState(),businessId,'QA','universal'));return {s,f};}
async function createOutput(s:LocalStore,input:CostingInput){await s.saveLocalCosting(input,null,'save-'+input.id);return s.applyLocalCostingToCatalog({businessId,generation:0,costingId:input.id,costingRevision:0,catalogId:'item-'+input.id,expectedRevision:null,newName:input.name,opId:'apply-'+input.id});}
const line=(id:string,item:CatalogItem,quantityMilli:number)=>({id,label:item.name,unit:item.unit,quantityMilli,unitPrice:item.unitPrice,unitCost:item.unitCost,catalogSnapshot:snapshotCatalogItem(item,businessId)});
const edit=(item:CatalogItem,patch:Partial<CatalogInput>):Required<CatalogInput>=>{const {revision:_,unitPrice:__,...input}=item;return {...input,...patch};};
async function opening(s:LocalStore,item:CatalogItem,quantityMilli:number){await s.applyLocalStock({businessId,catalogId:item.id,unit:item.unit as 'kg'|'g'|'piece',expectedRevision:0,opId:'open-'+item.id,action:{type:'opening',quantityMilli}});}
test('one draft snapshot aggregates exact recipe/kit and direct product demand, keeps source revisions, unknown/unlinked amounts, and aggregates shared confirmation',async()=>{
 const {s,f}=await initialize(),flour=await s.createLocalCatalogItem(base('flour'),'flour'),untracked=await s.createLocalCatalogItem(base('untracked','g'),'untracked'),service=await s.createLocalCatalogItem({...base('service','hour'),kind:'service'},'service');
 await opening(s,flour,7000);
 const cake=await createOutput(s,recipe('cake','recipe',q(2000,'kg'),[ingredient('600g',flour,600000,'g'),manual('flour',1000,'piece'),ingredient('no-stock',untracked,4000,'g'),ingredient('service',service,1000,'hour'),ingredient('labor',flour,1000,'kg','labor')]));
 const kit=await createOutput(s,recipe('kit','kit',q(1000),[ingredient('row-a',flour,2000),ingredient('row-b',flour,1550,'kg','packaging')]));
 const current=await s.updateLocalCatalogItem(edit(flour,{name:'flour renamed',unitCost:999}),0,'renamed');
 const prior=await s.createLocalOrder({businessId,id:'earlier',title:'QA earlier reserve',lines:[line('sale',current,2000)]},'earlier');await s.applyLocalOrder({businessId,orderId:prior.id,opId:'earlier-confirm',expectedRevision:0,action:{type:'confirm'}});
 const o=await s.createLocalOrder({businessId,id:'draft',title:'QA draft',lines:[line('cake',cake,1500),line('kit',kit,1000),line('sale',current,2000)]},'draft');
 const before=await s.exportBackup(4),raw=await new Promise<IDBDatabase>((ok,no)=>{const r=f.open('component-demand');r.onsuccess=()=>ok(r.result);r.onerror=()=>no(r.error);});
 const proto=Object.getPrototypeOf(raw) as IDBDatabase,original=proto.transaction;let calls:{mode:IDBTransactionMode|undefined;stores:string[]}[]=[];
 proto.transaction=function(names,mode?,options?){calls.push({mode,stores:typeof names==='string'?[names]:Array.from(names)});return original.call(this,names,mode,options);};
 let snapshot;try{snapshot=await s.readLocalOrderStockSnapshot(o.id);}finally{proto.transaction=original;raw.close();}
 assert.equal(calls.length,1);assert.equal(calls[0].mode,'readonly');assert.deepEqual([...calls[0].stores].sort(),['bonus_movements','cash_movements','costing_versions','directory_operations','directory_records','order_operations','orders','purchase_plan_versions','saved_documents','stock_ledgers','workspace_state']);assert.equal(snapshot?.orderRevision,0);
 const demand=snapshot?.componentDemand;assert.ok(demand);assert.equal(demand.hasRecipes,true);
 const flourDemand=demand.groups.find(row=>row.catalogId==='flour')!,unknown=demand.groups.find(row=>row.catalogId==='untracked')!;
 assert.deepEqual([flourDemand.unit,flourDemand.required.quantityMilli,flourDemand.availableMilli,flourDemand.shortage?.quantityMilli],['kg',6000,5000,1000]);
 assert.deepEqual(flourDemand.sources.map(row=>[row.orderLineId,row.componentId,row.costingRevision,row.catalogVersion,row.amount.quantityMilli]),[['cake','600g',0,0,450],['kit','row-a',0,0,2000],['kit','row-b',0,0,1550],['sale',null,null,1,2000]]);
 assert.equal(unknown.required.quantityMilli,3000);assert.equal(unknown.availableMilli,null);assert.equal(unknown.shortage,null);
 assert.deepEqual(demand.unresolved.map(r=>[r.reason,r.source.componentId,r.source.amount?.exact]),[['manual_component','flour','3/4']]);
 assert.equal(demand.unresolved[0].source.amount?.issue,'fractional_piece');assert.equal(demand.groups.length,2);
 assert.deepEqual((await s.readLocalOrderStockSnapshot(o.id))?.componentDemand,demand);assert.deepEqual(await s.exportBackup(4),before);
 await s.applyLocalOrder({businessId,orderId:o.id,opId:'date-only',expectedRevision:0,action:{type:'set_details',title:o.title,dueDate:'2027-01-03',notes:o.notes,clientId:o.clientId}});assert.deepEqual((await s.readLocalOrderStockSnapshot(o.id))?.componentDemand,demand);
 const proposal=(await s.readLocalOrderStockSnapshot(o.id))!.materialProposal!;assert.equal(proposal.groups[0].quantityMilli,4000);
 await s.applyLocalOrder({businessId,orderId:o.id,opId:'confirm',expectedRevision:1,action:{type:'confirm',materialPlan:approveMaterialPlan(proposal,new Map([['flour',4000]]))}});
 const after=await s.exportBackup(4);assert.deepEqual(after.costingVersions,before.costingVersions);assert.equal(after.stockLedgers.length,1);assert.equal(after.stockLedgers[0].events.length,3);const actual=await s.readLocalOrderStockSnapshot(o.id);assert.equal(actual?.componentDemand,null);assert.equal(actual?.view.lines.find(r=>r.binding.lineId==='sale')?.reservation?.reservedMilli,1000);assert.equal(actual?.view.materials?.[0].reservation.plannedMilli,4000);assert.equal(actual?.view.materials?.[0].reservation.reservedMilli,4000);assert.equal(actual?.view.lines.filter(r=>r.binding.mode==='tracked').length,1);s.close();
});
test('exact fractions and overflow never become rounded stock amounts; g↔kg conversion both ways, fractional pieces, sub-thousandth and incompatible historic source',async()=>{
 const {s}=await initialize(),pieces=await s.createLocalCatalogItem(base('piece','piece'),'pieces'),grams=await s.createLocalCatalogItem(base('grams','g'),'grams'),kg=await s.createLocalCatalogItem(base('kg'),'kg'),changed=await s.createLocalCatalogItem(base('changed','liter'),'changed');
 await opening(s,pieces,1000);await opening(s,grams,1000);await opening(s,kg,1000);
 const fractional=await createOutput(s,recipe('fraction','recipe',q(3000),[ingredient('one',pieces,1000,'piece')]));
 const tiny=await createOutput(s,recipe('tiny','recipe',q(3000,'kg'),[ingredient('tiny',grams,1,'g')]));
 const converted=await createOutput(s,recipe('converted','kit',q(1000),[ingredient('mass',grams,1,'kg'),ingredient('changed',changed,1000,'liter')]));
 const huge=await createOutput(s,recipe('huge','recipe',q(1,'kg'),[ingredient('large',kg,1000)]));
 await s.updateLocalCatalogItem(edit(changed,{unit:'meter'}),0,'changed-unit');
 await s.createLocalOrder({businessId,id:'draft',title:'QA',lines:[line('fraction',fractional,1000),line('tiny',tiny,1),line('converted',converted,1000),line('huge',huge,Number.MAX_SAFE_INTEGER)]},'draft');
 const archive=await s.exportBackup(4),demand=(await s.readLocalOrderStockSnapshot('draft'))?.componentDemand;assert.ok(demand);
 const piece=demand.groups.find(r=>r.catalogId==='piece')!,g=demand.groups.find(r=>r.catalogId==='grams')!,big=demand.groups.find(r=>r.catalogId==='kg')!;
 assert.deepEqual(piece.required,{quantityMilli:null,exact:'1/3',issue:'fractional_piece'});assert.equal(piece.shortage?.quantityMilli,0);
 assert.deepEqual(g.required,{quantityMilli:null,exact:'3000001/3000000',issue:'sub_milli'});assert.deepEqual(g.shortage,{quantityMilli:null,exact:'1/3000000',issue:'sub_milli'});
 assert.deepEqual(big.required,{quantityMilli:null,exact:String(Number.MAX_SAFE_INTEGER),issue:'overflow'});assert.equal(big.shortage?.quantityMilli,null);assert.equal(big.shortage?.exact,String(BigInt(Number.MAX_SAFE_INTEGER)-1n));
 assert.equal(demand.unresolved.length,1);assert.equal(demand.unresolved[0].reason,'incompatible_source');assert.equal(demand.unresolved[0].source.amount?.quantityMilli,1000);
 assert.deepEqual(await s.exportBackup(4),archive);s.close();
});
test('detachment and manual order lines give unknown composition, not a guessed current recipe or product',async()=>{
 const {s}=await initialize(),flour=await s.createLocalCatalogItem(base('flour'),'flour');
 let item=await createOutput(s,recipe('cake','recipe',q(1000),[ingredient('one',flour,2000)]));
 item=await s.updateLocalCatalogItem(edit(item,{priceRule:{kind:'manual',unitPrice:100}}),0,'detach');
 item=await s.updateLocalCatalogItem(edit(item,{priceRule:{kind:'manual',unitPrice:null}}),1,'revert');
 await s.createLocalOrder({businessId,id:'draft',title:'QA',lines:[line('unbound',item,1000),{id:'manual',label:item.name,unit:'piece',quantityMilli:1000,unitCost:null,unitPrice:null}]},'draft');
 const before=await s.exportBackup(4),d=(await s.readLocalOrderStockSnapshot('draft'))?.componentDemand;assert.ok(d);assert.equal(d.hasRecipes,true);assert.deepEqual(d.groups,[]);assert.deepEqual(d.unresolved.map(r=>[r.reason,r.source.orderLineId]),[['missing_recipe','unbound'],['manual_order','manual']]);assert.deepEqual(await s.exportBackup(4),before);s.close();
});

test('missing current ingredient is unresolved; rational pieces sum before conversion but individual fractional norms stay flagged',async()=>{
 const {s}=await initialize(),pieces=await s.createLocalCatalogItem(base('pieces','piece'),'pieces');await opening(s,pieces,1000);
 const product=await createOutput(s,recipe('three','recipe',q(3000),[ingredient('one',pieces,1000,'piece')]));
 const order=await s.createLocalOrder({businessId,id:'draft',title:'QA',lines:[line('one',product,1000),line('two',product,1000),line('three',product,1000)]},'draft');
 const before=await s.exportBackup(4),snapshot=(await s.readLocalOrderStockSnapshot(order.id))!;
 assert.deepEqual(snapshot.componentDemand?.groups[0].required,{quantityMilli:1000,exact:'1',issue:null});assert.equal(snapshot.componentDemand?.groups[0].sources.length,3);assert.ok(snapshot.componentDemand?.groups[0].sources.every(source=>source.amount.issue==='fractional_piece'&&source.amount.exact==='1/3'));
 // In a valid archive, historical ingredient evidence cannot disappear. The
 // detached pure view still must not guess when a current item is unavailable.
 const missing=draftComponentDemand(order,snapshot.costingSources,new Map(order.lines.map(line=>[line.id,product])),new Map(),()=>{throw Error('must not consult unrelated stock');});
 assert.deepEqual(missing.groups,[]);assert.ok(missing.unresolved.every(row=>row.reason==='missing_source'&&row.source.amount?.exact==='1/3'));assert.equal(missing.unresolved.length,3);assert.deepEqual(await s.exportBackup(4),before);s.close();
});
