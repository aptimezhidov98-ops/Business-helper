import {nonNegativeInteger,positiveInteger,sumIntegers} from './money.ts';

/** Accounting valuation, not a second persisted quantity ledger. All amounts
 * are integer kopecks, quantities are thousandths of the ledger's unit. */
export type StockCostMethod='average'|'fifo';
export type StockCostEnable={readonly type:'cost_enable';readonly method:StockCostMethod;readonly totalKopecks:number|null};
export type StockCostChange={readonly type:'cost_method';readonly method:StockCostMethod};
export type StockCostEvidence={readonly method:StockCostMethod;readonly kind:'acquire'|'consume'|'return'|'none';readonly totalKopecks:number|null};
export type StockCostSlice={readonly quantityMilli:number;readonly totalKopecks:number|null};
export type StockCostSummary={readonly method:StockCostMethod;readonly totalKopecks:number|null;readonly knownQuantityMilli:number;readonly unknownQuantityMilli:number};
const exact=(v:unknown,keys:readonly string[]):v is Record<string,unknown>=>typeof v==='object'&&v!==null&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const invalid=()=>new Error('Некорректные данные фактической себестоимости.');
function method(v:unknown):StockCostMethod{if(v!=='average'&&v!=='fifo')throw invalid();return v;}
function cost(v:unknown):number|null{return v===null?null:nonNegativeInteger(v as number,'Фактическая сумма');}
export function normalizeStockCostAction(v:unknown):StockCostEnable|StockCostChange{
 if(!v||typeof v!=='object'||!('type'in v))throw invalid();
 const row=v as Record<string,unknown>;if(row.type==='cost_enable'){if(!exact(row,['type','method','totalKopecks']))throw invalid();return {type:'cost_enable',method:method(row.method),totalKopecks:cost(row.totalKopecks)};}
 if(row.type==='cost_method'){if(!exact(row,['type','method']))throw invalid();return {type:'cost_method',method:method(row.method)};}throw invalid();
}
export function normalizeStockCostEvidence(v:unknown):StockCostEvidence{
 if(!exact(v,['method','kind','totalKopecks'])||typeof v.kind!=='string'||!['acquire','consume','return','none'].includes(v.kind))throw invalid();const totalKopecks=cost(v.totalKopecks),kind=v.kind as StockCostEvidence['kind'];if(kind==='none'&&totalKopecks!==0)throw invalid();return {method:method(v.method),kind,totalKopecks};
}
export function costTotal(rows:readonly StockCostSlice[]):number|null{
 // Even if some cost is unknown, the known part must fit the money bound.
 const known=sumIntegers(rows.flatMap(r=>r.totalKopecks===null?[]:[r.totalKopecks]));return rows.some(r=>r.totalKopecks===null)?null:known;
}
function checkedSlice(row:StockCostSlice):StockCostSlice{return {quantityMilli:positiveInteger(row.quantityMilli,'Количество фактической себестоимости'),totalKopecks:cost(row.totalKopecks)};}
/** Round each partial draw down, carry every remaining kopeck with the
 * residual quantity. Exact integer arithmetic, never floating point. */
function split(row:StockCostSlice,quantityMilli:number):[StockCostSlice,StockCostSlice|null]{
 positiveInteger(quantityMilli,'Количество фактической себестоимости');if(quantityMilli>row.quantityMilli)throw invalid();if(quantityMilli===row.quantityMilli)return [row,null];const totalKopecks=row.totalKopecks===null?null:Number(BigInt(row.totalKopecks)*BigInt(quantityMilli)/BigInt(row.quantityMilli));return [{quantityMilli,totalKopecks},{quantityMilli:row.quantityMilli-quantityMilli,totalKopecks:row.totalKopecks===null?null:row.totalKopecks-totalKopecks!}];
}
/** Owned by one replay; queue compacts only after a significant drained prefix. */
class CostQueue{
 private rows:StockCostSlice[]=[];private head=0;quantity=0;known=0;unknown=0;
 get total():number|null{return this.unknown?null:this.known;}
 append(input:StockCostSlice):void{
  const row=checkedSlice(input),quantity=sumIntegers([this.quantity,row.quantityMilli]),known=sumIntegers([this.known,row.totalKopecks??0]),unknown=sumIntegers([this.unknown,row.totalKopecks===null?row.quantityMilli:0]);this.rows.push(row);this.quantity=quantity;this.known=known;this.unknown=unknown;
 }
 take(quantity:number):StockCostSlice[]{
  nonNegativeInteger(quantity,'Количество фактической себестоимости');if(quantity>this.quantity)throw invalid();let remaining=quantity;const result:StockCostSlice[]=[];
  while(remaining){const row=this.rows[this.head],take=Math.min(remaining,row.quantityMilli),[used,left]=split(row,take);result.push(used);remaining-=take;if(left)this.rows[this.head]=left;else this.head++;this.quantity-=take;this.known-=used.totalKopecks??0;if(used.totalKopecks===null)this.unknown-=take;}
  if(!this.quantity){this.rows=[];this.head=0;}else if(this.head>1024&&this.head*2>=this.rows.length){this.rows=this.rows.slice(this.head);this.head=0;}
  return result;
 }
}
export type CostLotPortion={readonly id:string|null;readonly quantityMilli:number};
export class StockCostProjection{
 private pool=new CostQueue();private issued=new Map<string,CostQueue>();
 method:StockCostMethod;
 constructor(method:StockCostMethod,physicalMilli:number,openingCost:number|null){this.method=method;nonNegativeInteger(physicalMilli,'Физический остаток');if(!physicalMilli&&openingCost!==0)throw invalid();if(physicalMilli)this.pool.append({quantityMilli:physicalMilli,totalKopecks:openingCost});}
 get quantity():number{return this.pool.quantity;}
 summary():StockCostSummary{return {method:this.method,totalKopecks:this.pool.total,knownQuantityMilli:this.pool.quantity-this.pool.unknown,unknownQuantityMilli:this.pool.unknown};}
 change(next:StockCostMethod){if(this.quantity||next===this.method)throw Error('Метод можно изменить только при нулевом физическом остатке.');this.method=next;}
 acquire(slices:readonly StockCostSlice[]):void{
  if(!slices.length)return;if(this.method==='fifo'){for(const row of slices)this.pool.append(row);return;}
  const quantityMilli=sumIntegers([this.pool.quantity,...slices.map(s=>s.quantityMilli)]),incoming=costTotal(slices),totalKopecks=this.pool.total===null||incoming===null?null:sumIntegers([this.pool.total,incoming]);const next=new CostQueue();next.append({quantityMilli,totalKopecks});this.pool=next;
 }
 consume(quantityMilli:number):StockCostSlice[]{return this.pool.take(quantityMilli);}
 private key(orderId:string,lineId:string,lotId:string|null){return JSON.stringify([orderId,lineId,lotId]);}
 private queue(orderId:string,lineId:string,lotId:string|null){const key=this.key(orderId,lineId,lotId),prior=this.issued.get(key);if(prior)return prior;const next=new CostQueue();this.issued.set(key,next);return next;}
 registerUnknown(orderId:string,lineId:string,lotId:string|null,quantityMilli:number){if(quantityMilli)this.queue(orderId,lineId,lotId).append({quantityMilli,totalKopecks:null});}
 /** Assign the deterministic costing slices to the observed physical lot
  * portions; FIFO here is accounting only, not a replacement for FEFO. */
 recordIssue(orderId:string,lineId:string,slices:readonly StockCostSlice[],portions:readonly CostLotPortion[]):void{
  const remaining=new CostQueue();for(const slice of slices)remaining.append(slice);for(const portion of portions)for(const slice of remaining.take(portion.quantityMilli))this.queue(orderId,lineId,portion.id).append(slice);if(remaining.quantity)throw invalid();
 }
 /** If a lot was issued before expiry tracking, its physical return is
  * permitted by the stock ledger only as an operation-derived unknown lot;
  * its accounting provenance still belongs to the original untracked issue. */
 returnSlices(orderId:string,lineId:string,portions:readonly CostLotPortion[]):StockCostSlice[]{
  const result:StockCostSlice[]=[];for(const p of portions){const exact=this.issued.get(this.key(orderId,lineId,p.id)),prior=exact??(p.id!==null?this.issued.get(this.key(orderId,lineId,null)):undefined);if(!prior)throw invalid();result.push(...prior.take(p.quantityMilli));}return result;
 }
}
