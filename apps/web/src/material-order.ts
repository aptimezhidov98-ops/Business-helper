import {applyOrderCommand,type Order,type OrderCommand} from '../../../packages/domain/src/orders.ts';
import {addNorm,normMilli,normText,parseNorm,totalNorm,normalizeMaterialPlan,neededProduction,actualNorm,compare,type MaterialPlan,type MaterialGroupPlan,type MaterialPin,type MaterialMovement,type Ratio} from '../../../packages/domain/src/order-material.ts';
import type {CatalogItem} from '../../../packages/domain/src/catalog.ts';
import type {StockScope,StockSource,StockReservationInputV2} from '../../../packages/domain/src/stock.ts';
import {draftComponentDemand,type DraftComponentDemand} from './component-demand.ts';
import type {OrderCostingSource} from './stock-view.ts';
import type {PlannedStockEffect,StockLineBinding} from './order-stock.ts';

const bad=()=>new Error('Материалы заказа или версия склада изменились. Проверьте и подтвердите актуальный расчёт.');
const same=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
export type MaterialProposalGroup=Omit<MaterialGroupPlan,'quantityMilli'>&ReturnType<typeof normMilli>&{readonly name:string;readonly availableMilli:number|null};
export type MaterialProposal={readonly lineIds:readonly string[];readonly pins:readonly MaterialPin[];readonly groups:readonly MaterialProposalGroup[]};
export type MaterialEvidence=(order:Order,plan:MaterialPlan,scope:readonly StockLineBinding[])=>void;
export function materialCatalogIds(order:Order,sources:readonly OrderCostingSource[],history:ReadonlyMap<string,CatalogItem>):string[]{
 const ids=new Set<string>();
 for(const line of order.lines)if(line.catalogSnapshot&&history.get(line.id)?.kind==='product')ids.add(line.catalogSnapshot.catalogId);
 for(const {snapshot} of sources)for(const component of snapshot.lines)if(component.category!=='labor'&&component.rate.kind==='catalog'&&component.rate.sourceKind!=='service')ids.add(component.rate.source.catalogId);
 return [...ids].sort(compare);
}
export function proposeMaterialPlan(order:Order,sources:readonly OrderCostingSource[],history:ReadonlyMap<string,CatalogItem>,catalog:ReadonlyMap<string,CatalogItem>,ledgerRevision:(id:string)=>number|null,available:(id:string)=>number|null,demand?:DraftComponentDemand):MaterialProposal|null{
 if(!sources.length)return null;
 for(const {snapshot} of sources)for(const component of snapshot.lines)if(component.category!=='labor'&&component.rate.kind==='catalog'&&component.rate.sourceKind!=='service'){
  const source=component.rate.source,item=catalog.get(source.catalogId);if(!item||item.revision<source.catalogVersion)throw bad();
 }
 const pins=materialCatalogIds(order,sources,history).map(catalogId=>{
  const item=catalog.get(catalogId);if(!item||item.businessId!==order.businessId)throw bad();
  const revision=ledgerRevision(catalogId);
  if(revision!==null&&(item.kind!=='product'||item.unit==='hour'||item.unit==='service'))throw bad();
  return {catalogId,catalogVersion:item.revision,ledgerRevision:revision};
 });
 const view=demand??draftComponentDemand(order,sources,history,catalog,available);
 const groups:MaterialProposalGroup[]=[];
 for(const group of view.groups){
  if(!group.active||ledgerRevision(group.catalogId)===null)continue;
  const perLine=new Map<string,Ratio>();
  for(const source of group.sources){
   if(source.componentId===null||source.costingId===null)continue;
   const exact=parseNorm(source.amount.exact),prev=perLine.get(source.orderLineId);perLine.set(source.orderLineId,prev?addNorm(prev,exact):exact);
  }
  if(!perLine.size)continue;
  const contributions=[...perLine].sort(([a],[b])=>compare(a,b)).map(([lineId,value])=>({lineId,exact:normText(value)}));
  groups.push({catalogId:group.catalogId,name:group.name,unit:group.unit,contributions,...normMilli(totalNorm(contributions),group.unit),availableMilli:group.availableMilli});
 }
 return {lineIds:sources.map(row=>row.lineId).sort(compare),pins,groups:groups.sort((a,b)=>compare(a.catalogId,b.catalogId))};
}
export function approveMaterialPlan(proposal:MaterialProposal,quantities:ReadonlyMap<string,number>):MaterialPlan{
 if(quantities.size!==proposal.groups.length)throw bad();
 return normalizeMaterialPlan({lineIds:proposal.lineIds,pins:proposal.pins,groups:proposal.groups.map(group=>({catalogId:group.catalogId,unit:group.unit,contributions:group.contributions,quantityMilli:quantities.get(group.catalogId)}))});
}
/** Exact history and current snapshot attest every source even when no
 * ledger is tracked. The seller's only editable values are nonrepresentable
 * aggregate quantities. A missing/extra pin or changed source cannot pass. */
export function checkMaterialPlan(plan:MaterialPlan,proposal:MaterialProposal|null,scope:readonly StockLineBinding[]):void{
 if(!proposal||!same(plan,approveMaterialPlan(proposal,new Map(plan.groups.map(g=>[g.catalogId,g.quantityMilli])))))throw bad();
 for(const binding of scope)if('source'in binding){
  const pin=plan.pins.find(p=>p.catalogId===binding.source.catalogId);
  if(pin&&(pin.catalogVersion!==binding.observedCatalogRevision||(binding.mode==='tracked')!==(pin.ledgerRevision!==null)))throw bad();
  if(binding.mode==='tracked'&&!pin)throw bad();
 }
}
type Group={scope:StockScope;inputs:StockReservationInputV2[]};
function confirmEffects(order:Order,plan:MaterialPlan,scope:readonly StockLineBinding[]):PlannedStockEffect[]{
 const groups=new Map<string,Group>(),pins=new Map(plan.pins.map(p=>[p.catalogId,p]));
 function add(kind:'direct'|'material',lineId:string,catalogId:string,unit:StockScope['unit'],quantityMilli:number){
  const pin=pins.get(catalogId);if(!pin||pin.ledgerRevision===null)throw bad();
  const stockScope={businessId:order.businessId,catalogId,unit},source:StockSource={...stockScope,catalogVersion:pin.catalogVersion};
  const group=groups.get(catalogId)??{scope:stockScope,inputs:[]};if(group.scope.unit!==unit)throw bad();
  group.inputs.push({kind,lineId,source,quantityMilli});groups.set(catalogId,group);
 }
 for(const binding of scope)if(binding.mode==='tracked'){
  const line=order.lines.find(l=>l.id===binding.lineId);if(!line||binding.source.catalogVersion!==pins.get(binding.source.catalogId)?.catalogVersion)throw bad();
  add('direct',line.id,binding.source.catalogId,binding.source.unit as StockScope['unit'],line.quantityMilli);
 }
 // Stable aggregate anchor belongs to a recipe line, never a direct SKU
 // line. All parents close this same reservation regardless of processing order.
 for(const group of plan.groups)add('material',group.contributions[0].lineId,group.catalogId,group.unit,group.quantityMilli);
 return [...groups.values()].sort((a,b)=>compare(a.scope.catalogId,b.scope.catalogId)).map(g=>({scope:g.scope,action:{type:'reserve_v2',orderId:order.id,lines:g.inputs.sort((a,b)=>compare(a.lineId,b.lineId))}}));
}
type Release={scope:StockScope;lines:{kind:'direct'|'material';lineId:string;quantityMilli:number}[]};
function movementEffects(order:Order,command:OrderCommand,scope:readonly StockLineBinding[],validatePins=true,projected?:Order):PlannedStockEffect[]{
 const plan=order.materialPlan,action=command.action;if(!plan||!('material'in action)||!action.material)throw bad();
 const after=projected??applyOrderCommand(order,command),{actual,pins}=action.material,actualMap=new Map(actual.map(a=>[a.catalogId,a.quantityMilli]));
 const effects:PlannedStockEffect[]=[],releases=new Map<string,Release>();
 const beforeClosed=new Map(order.materialClosed?.map(p=>[p.catalogId,p.quantityMilli])),afterClosed=new Map(after.materialClosed?.map(p=>[p.catalogId,p.quantityMilli]));
 function direct(binding:StockLineBinding,lineId:string,quantityMilli:number,release:boolean){
  if(binding.mode!=='tracked'||!quantityMilli)return;
  const scope={businessId:order.businessId,catalogId:binding.source.catalogId,unit:binding.source.unit as StockScope['unit']};
  if(release)addRelease(scope,'direct',lineId,quantityMilli);
  else effects.push({scope,action:{type:'fulfill',orderId:order.id,lineId,quantityMilli}});
 }
 function addRelease(scope:StockScope,kind:'direct'|'material',lineId:string,quantityMilli:number){
  if(!quantityMilli)return;const rows=releases.get(scope.catalogId)??{scope,lines:[]};
  rows.lines.push({kind,lineId,quantityMilli});releases.set(scope.catalogId,rows);
 }
 const line='lineId'in action?order.lines.find(l=>l.id===action.lineId):undefined;
 const produced=line&&action.type==='manufacture_line'?action.quantityMilli:line&&action.type==='fulfill_line'?neededProduction(line,action.quantityMilli):0;
 if(action.type==='fulfill_line'&&line){const b=scope.find(b=>b.lineId===line.id);if(!b)throw bad();direct(b,line.id,action.quantityMilli,false);}
 const cancel=action.type==='cancel_all'||action.type==='cancel_line';
 if(cancel)for(const binding of scope){
  const before=order.lines.find(l=>l.id===binding.lineId)!,next=after.lines.find(l=>l.id===binding.lineId)!;
  direct(binding,before.id,next.cancelledMilli-before.cancelledMilli,true);
 }
 for(const group of plan.groups){
  const stockScope={businessId:order.businessId,catalogId:group.catalogId,unit:group.unit},planned=(afterClosed.get(group.catalogId)??0)-(beforeClosed.get(group.catalogId)??0),anchor=group.contributions[0].lineId;
  if(cancel){addRelease(stockScope,'material',anchor,planned);continue;}
  if(produced&&line&&group.contributions.some(c=>c.lineId===line.id)){
   const actualMilli=actualMap.get(group.catalogId);if(actualMilli===undefined||group.unit==='piece'&&actualMilli%1000!==0)throw bad();actualMap.delete(group.catalogId);
   effects.push({scope:stockScope,action:{type:'material_settle',orderId:order.id,lineId:anchor,plannedMilli:planned,actualMilli}});
  }else if(planned)throw bad();
 }
 if(actualMap.size)throw bad();
 for(const row of releases.values())effects.push({scope:row.scope,action:{type:'release_v2',orderId:order.id,all:action.type==='cancel_all',lines:row.lines.sort((a,b)=>compare(a.lineId,b.lineId))}});
 effects.sort((a,b)=>compare(a.scope.catalogId,b.scope.catalogId));
 if(new Set(effects.map(e=>e.scope.catalogId)).size!==effects.length)throw bad();
 if(validatePins&&!same(effects.map(e=>e.scope.catalogId),pins.map(p=>p.catalogId)))throw bad();
 return effects;
}
export function materialEffects(order:Order,command:OrderCommand,scope:readonly StockLineBinding[],projected?:Order):PlannedStockEffect[]{
 if(command.action.type==='confirm'&&command.action.materialPlan)return confirmEffects(order,command.action.materialPlan,scope);
 return movementEffects(order,command,scope,true,projected);
}
export function materialEffectPins(command:OrderCommand):ReadonlyMap<string,number>{
 const action=command.action;
 if(action.type==='confirm'&&action.materialPlan)return new Map(action.materialPlan.pins.flatMap(p=>p.ledgerRevision===null?[]:[[p.catalogId,p.ledgerRevision]]));
 if('material'in action&&action.material)return new Map(action.material.pins.map(p=>[p.catalogId,p.revision]));
 throw bad();
}
/** The form can preview normative values and exact pins without writing.
 * Uses current ledger revisions from the same atomic order snapshot. */
export function materialProductionNorm(order:Order,lineId:string,quantityMilli:number,issue:boolean){
 const line=order.lines.find(l=>l.id===lineId);if(!line||!order.materialPlan)throw bad();
 const produced=issue?neededProduction(line,quantityMilli):quantityMilli;
 return produced>0?order.materialPlan.groups.filter(g=>g.contributions.some(c=>c.lineId===lineId)).map(group=>({catalogId:group.catalogId,unit:group.unit,...actualNorm(group,line,produced)})):[];
}
export function prepareMaterialMovement(order:Order,command:OrderCommand,scope:readonly StockLineBinding[],revisions:ReadonlyMap<string,number>,actual:MaterialMovement['actual']):MaterialMovement{
 const action=command.action;if(!['manufacture_line','fulfill_line','cancel_line','cancel_all'].includes(action.type))throw bad();
 const raw={...command,action:{...action,material:{pins:[],actual}}} as OrderCommand;
 const effects=movementEffects(order,raw,scope,false);
 return {pins:effects.map(e=>{const revision=revisions.get(e.scope.catalogId);if(revision===undefined)throw bad();return {catalogId:e.scope.catalogId,revision};}),actual:[...actual].sort((a,b)=>compare(a.catalogId,b.catalogId))};
}
