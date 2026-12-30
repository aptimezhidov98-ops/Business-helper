import type {CatalogItem} from '../../../packages/domain/src/catalog.ts';
import type {CostingSnapshot} from '../../../packages/domain/src/costing.ts';
import type {Order,Unit} from '../../../packages/domain/src/orders.ts';
import type {StockUnit} from '../../../packages/domain/src/stock.ts';
import type {OrderCostingSource} from './stock-view.ts';

type Ratio={n:bigint;d:bigint}; // exact quantity in thousandths of the explicit unit
export type DemandIssue='fractional_piece'|'sub_milli'|'overflow';
export type DemandAmount={readonly quantityMilli:number|null;readonly exact:string;readonly issue:DemandIssue|null};
type Origin={readonly orderLineId:string;readonly orderLabel:string;readonly componentId:string|null;readonly componentLabel:string;readonly costingId:string|null;readonly costingName:string|null;readonly costingRevision:number|null;readonly catalogId:string|null;readonly catalogVersion:number|null};
export type DemandSource=Origin & {readonly unit:Unit;readonly amount:DemandAmount};
export type UnresolvedDemand={readonly reason:'manual_component'|'manual_order'|'missing_recipe'|'missing_source'|'incompatible_source';readonly source:Origin & {readonly unit:Unit;readonly amount:DemandAmount|null}};
export type DemandGroup={readonly catalogId:string;readonly name:string;readonly active:boolean;readonly unit:StockUnit;readonly required:DemandAmount;readonly availableMilli:number|null;readonly shortage:DemandAmount|null;readonly sources:readonly DemandSource[]};
export type DraftComponentDemand={readonly hasRecipes:boolean;readonly groups:readonly DemandGroup[];readonly unresolved:readonly UnresolvedDemand[]};
const physical=(unit:Unit):unit is StockUnit=>unit==='piece'||unit==='kg'||unit==='g'||unit==='liter'||unit==='meter';
const zero:Ratio={n:0n,d:1n};
function gcd(a:bigint,b:bigint):bigint{while(b){[a,b]=[b,a%b];}return a;}
function fraction(n:bigint,d:bigint):Ratio{if(d<=0n||n<0n)throw new Error('Некорректная норма потребления.');const divisor=gcd(n,d);return {n:n/divisor,d:d/divisor};}
function add(a:Ratio,b:Ratio):Ratio{const common=gcd(a.d,b.d);return fraction(a.n*(b.d/common)+b.n*(a.d/common),a.d*(b.d/common));}
function convert(value:Ratio,from:Unit,to:Unit):Ratio|null{
 if(from===to)return value;
 if(from==='kg'&&to==='g')return fraction(value.n*1000n,value.d);
 if(from==='g'&&to==='kg')return fraction(value.n,value.d*1000n);
 return null;
}
function amount(value:Ratio,unit:Unit):DemandAmount{
 // Exact fraction in the user-facing unit, not in thousandths.
 const exact=fraction(value.n,value.d*1000n),text=exact.d===1n?String(exact.n):exact.n+'/'+exact.d;
 const issue=value.n>BigInt(Number.MAX_SAFE_INTEGER)*value.d?'overflow':unit==='piece'&&exact.d!==1n?'fractional_piece':value.n%value.d!==0n?'sub_milli':null;
 return {quantityMilli:issue?null:Number(value.n/value.d),exact:text,issue};
}
export function demandQuantityDisplay(value:DemandAmount):string{
 if(value.quantityMilli===null)return value.exact;
 const n=BigInt(value.quantityMilli),part=String(n%1000n).padStart(3,'0').replace(/0+$/,'');return String(n/1000n)+(part?','+part:'');
}
function sourceOrigin(line:Order['lines'][number],snapshot:CostingSnapshot|null,componentId:string|null,componentLabel:string,catalogId:string|null,catalogVersion:number|null):Origin{
 return {orderLineId:line.id,orderLabel:line.label,componentId,componentLabel,costingId:snapshot?.id??null,costingName:snapshot?.name??null,costingRevision:snapshot?.revision??null,catalogId,catalogVersion};
}
/** A norm for a draft only, not a reservation or stock command.
 * Uses verified historical sources; a stable SKU is resolved to the current
 * physical stock unit, never by a matching name, price or newer recipe. */
export function draftComponentDemand(order:Order,costings:readonly OrderCostingSource[],history:ReadonlyMap<string,CatalogItem>,catalog:ReadonlyMap<string,CatalogItem>,available:(id:string)=>number|null):DraftComponentDemand{
 const byLine=new Map(costings.map(row=>[row.lineId,row.snapshot])),groups=new Map<string,{item:CatalogItem;unit:StockUnit;total:Ratio;sources:DemandSource[]}>(),unresolved:UnresolvedDemand[]=[];
 const hasRecipes=costings.length>0||[...history.values()].some(item=>item.kind==='recipe'||item.kind==='kit');
 function unbound(reason:UnresolvedDemand['reason'],origin:Origin,unit:Unit,need:Ratio|null){
  unresolved.push({reason,source:{...origin,unit,amount:need?amount(need,unit):null}});
 }
 function linked(origin:Origin,unit:Unit,need:Ratio){
  const item=origin.catalogId&&catalog.get(origin.catalogId);
  if(!item||item.businessId!==order.businessId){unbound('missing_source',origin,unit,need);return;}
  if(item.kind!=='product'||!physical(item.unit)){unbound('incompatible_source',origin,unit,need);return;}
  const converted=convert(need,unit,item.unit);
  if(!converted){unbound('incompatible_source',origin,unit,need);return;}
  let group=groups.get(item.id);if(!group){group={item,unit:item.unit,total:zero,sources:[]};groups.set(item.id,group);}
  group.total=add(group.total,converted);group.sources.push({...origin,unit:group.unit,amount:amount(converted,group.unit)});
 }
 // Direct-only orders already have a stock preview. Do not construct a
 // second aggregate for them; only preserve the explicit unknown composition
 // of a manual order line (which may have been detached from a recipe).
 if(!hasRecipes){
  for(const line of order.lines)if(!line.catalogSnapshot)unbound('manual_order',sourceOrigin(line,null,null,line.label,null,null),line.unit,null);
  return {hasRecipes,groups:[],unresolved};
 }
 for(const line of order.lines){
  const snapshot=byLine.get(line.id),pin=line.catalogSnapshot,historical=history.get(line.id);
  if(snapshot){
   // Order/catalog/application validation already established these pins.
   if(!pin||!historical||historical.kind!==snapshot.kind||historical.id!==pin.catalogId||historical.revision!==pin.catalogVersion||snapshot.businessId!==order.businessId||snapshot.output.unit!==line.unit){unbound('incompatible_source',sourceOrigin(line,snapshot,null,line.label,pin?.catalogId??null,pin?.catalogVersion??null),line.unit,null);continue;}
   for(const component of snapshot.lines){
    if(component.category==='labor'||component.rate.kind==='catalog'&&component.rate.sourceKind==='service')continue;
    const need=fraction(BigInt(component.consumed.quantityMilli)*BigInt(line.quantityMilli),BigInt(snapshot.output.quantityMilli)),unit=component.consumed.unit;
    if(component.rate.kind==='manual'){unbound('manual_component',sourceOrigin(line,snapshot,component.id,component.label,null,null),unit,need);continue;}
    const source=component.rate.source;
    linked(sourceOrigin(line,snapshot,component.id,component.label,source.catalogId,source.catalogVersion),unit,need);
   }
   continue;
  }
  const origin=sourceOrigin(line,null,null,line.label,pin?.catalogId??null,pin?.catalogVersion??null);
  if(!pin){unbound('manual_order',origin,line.unit,null);continue;}
  if(!historical){unbound('missing_source',origin,line.unit,null);continue;}
  if(historical.kind==='recipe'||historical.kind==='kit'){unbound('missing_recipe',origin,line.unit,null);continue;}
  if(historical.kind==='product')linked(origin,line.unit,fraction(BigInt(line.quantityMilli),1n));
  // Services are never material consumption.
 }
 return {hasRecipes,groups:[...groups.values()].map(({item,unit,total,sources})=>{
  const availableMilli=available(item.id),remaining=availableMilli===null?null:total.n-BigInt(availableMilli)*total.d;
  return {catalogId:item.id,name:item.name,active:item.active,unit,required:amount(total,unit),availableMilli,shortage:remaining===null?null:amount(fraction(remaining>0n?remaining:0n,total.d),unit),sources};
 }),unresolved};
}
