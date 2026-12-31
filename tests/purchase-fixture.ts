import {IDBFactory} from 'fake-indexeddb';
import {openLocalStore} from '../apps/web/src/local-store.ts';
import {createWorkspace} from '../packages/domain/src/workspace.ts';
import {snapshotCatalogItem,type CatalogItem} from '../packages/domain/src/catalog.ts';
import type {Order,OrderAction,Unit} from '../packages/domain/src/orders.ts';
export async function purchaseFixture(){
 const factory=new IDBFactory(),s=await openLocalStore(factory,'purchase-qa'),peer=await openLocalStore(factory,'purchase-qa'),businessId='biz';
 await s.updateState(w=>createWorkspace(w,businessId,'QA Закупка','universal'));
 async function product(id:string,name:string,unit:Unit,unitCost:number|null,physical:number|null){
  const item=await s.createLocalCatalogItem({businessId,id,name,kind:'product',unit,active:true,unitCost,priceRule:{kind:'manual',unitPrice:20000}},'create-'+id);
  if(physical!==null)await s.applyLocalStock({businessId,catalogId:id,unit:unit as 'piece'|'kg',expectedRevision:0,opId:'open-'+id,action:{type:'opening',quantityMilli:physical}});
  return item;
 }
 const shared=await product('shared','Крепёж', 'piece',10000,5000),other=await product('other','Крепёж','piece',null,0),free=await product('free','Расходник','kg',0,0),reserved=await product('reserved','Запас','piece',null,2000),untracked=await product('untracked','Без учёта','piece',500, null),done=await product('done','Закрытые работы','piece',700,2000);
 await s.saveLocalCosting({businessId,id:'kit',revision:0,name:'Набор',kind:'recipe',output:{quantityMilli:1000,unit:'piece'},lines:[{id:'material',label:shared.name,category:'material',consumed:{quantityMilli:4000,unit:'piece'},rate:{kind:'catalog',item:shared}}],overhead:{kind:'fixed',amount:0},priceRule:{kind:'manual',unitPrice:50000}},null,'save-kit');
 const kit=await s.applyLocalCostingToCatalog({businessId,generation:0,costingId:'kit',costingRevision:0,catalogId:'kit-card',expectedRevision:null,newName:'Набор',opId:'apply-kit'});
 const line=(id:string,item:CatalogItem,quantityMilli:number)=>({id,label:item.name,unit:item.unit,quantityMilli,unitPrice:item.unitPrice,unitCost:item.unitCost,catalogSnapshot:snapshotCatalogItem(item,businessId)});
 const command=(order:Order,action:OrderAction)=>s.applyLocalOrder({businessId,orderId:order.id,expectedRevision:order.revision,opId:order.id+'-'+order.revision,action});
 const mixed=await s.createLocalOrder({businessId,id:'mixed',lines:[line('direct',shared,4000),line('recipe',kit,1000)]},'create-mixed');
 const proposal=(await s.readLocalOrderStockSnapshot(mixed.id))!.materialProposal!;
 const materialPlan={lineIds:proposal.lineIds,pins:proposal.pins,groups:proposal.groups.map(({catalogId,unit,contributions,suggestedMilli})=>({catalogId,unit,contributions,quantityMilli:suggestedMilli!}))};
 await command(mixed,{type:'confirm',materialPlan});
 const open=await s.createLocalOrder({businessId,id:'mixed-other',lines:[line('other',other,2000),line('free',free,1250),line('reserved',reserved,2000),line('untracked',untracked,3000)]},'create-other-order');
 await command(open,{type:'confirm'});
 const {revision,unitPrice,...otherInput}=other;await s.updateLocalCatalogItem({...otherInput,active:false},revision,'inactive-other');
 let closed=await s.createLocalOrder({businessId,id:'closed',lines:[line('done',done,2000)]},'create-done');
 closed=await command(closed,{type:'confirm'});closed=await command(closed,{type:'fulfill_line',lineId:'done',quantityMilli:1000});await command(closed,{type:'cancel_all'});
 await s.createLocalOrder({businessId,id:'draft',lines:[line('direct',shared,10000)]},'create-draft');
 const intake=async()=>{const ledger=(await peer.readLocalStock('shared'))!;return peer.applyLocalStock({businessId,catalogId:'shared',unit:'piece',expectedRevision:ledger.events.length,opId:'peer-intake-'+ledger.events.length,action:{type:'intake',quantityMilli:2000}});};
 return {s,peer,shared,intake};
}
