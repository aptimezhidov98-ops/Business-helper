import {projectBonus,validateBonusTransitions,planBonusTransition,BonusRuleAuthority,type BonusCommand,type BonusTransition,type BonusProjection,type BonusRuleVersion} from '../../../packages/domain/src/loyalty-bonus.ts';
import type {Order,OrderAction} from '../../../packages/domain/src/orders.ts';
import type {StoredOrderEvent} from './order-stock.ts';
export const BONUS_STORE='bonus_movements';
export type BonusRecord={readonly sequence:number;readonly transition:BonusTransition};
const fail=()=>Error('История бонусов не согласована с подтверждёнными заказами.');
const equal=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
const exact=(v:unknown,keys:readonly string[]):v is Record<string,unknown>=>typeof v==='object'&&v!==null&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
export function createBonusStore(db:IDBDatabase){if(!db.objectStoreNames.contains(BONUS_STORE))db.createObjectStore(BONUS_STORE,{keyPath:'sequence'});}
export function bonusRelevant(action:OrderAction){return ['confirm','receive','refund','fulfill_line','cancel_line','cancel_all','set_price'].includes(action.type);}
export function bonusRecords(raw:unknown,businessId:string|null):BonusRecord[]{if(raw===undefined)return [];if(!Array.isArray(raw)||!raw.length||raw.length>20000||Object.keys(raw).length!==raw.length||businessId===null)throw fail();const movements=validateBonusTransitions(raw.map((row,i)=>{if(!exact(row,['sequence','transition'])||row.sequence!==i+1)throw fail();return row.transition;}));if(movements.some(r=>r.businessId!==businessId))throw fail();return movements.map((transition,i)=>({sequence:i+1,transition}));}
export function planOrderBonus(records:readonly BonusRecord[],order:Order,opId:string,kind:BonusCommand['kind'],generation:number,correction?:BonusCommand['correction']):BonusRecord|null{
 if(!order.bonus||!order.clientId)return null;
 const command:BonusCommand={businessId:order.businessId,clientId:order.clientId,orderId:order.id,orderRevision:order.revision,expectedGeneration:generation,opId,kind,...(correction?{correction}:{})};const p=planBonusTransition(records.map(r=>r.transition),command,order,order.bonus.quote,generation);if(p.replayed)throw fail();return p.row?{sequence:records.length+1,transition:p.row}:null;
}
/** Global sequence proves account conservation; replay the actual order
 * versions independently to prove every individual movement and omission. */
export function bonusArchive(raw:unknown,businessId:string|null,rules:readonly BonusRuleVersion[]){
 const records=bonusRecords(raw,businessId),authority=new BonusRuleAuthority(businessId??'',rules),groups=new Map<string,{rows:BonusTransition[];position:number;prior?:BonusProjection}>();
 for(const {transition:r} of records){const g=groups.get(r.orderId)??{rows:[],position:0};g.rows.push(r);groups.set(r.orderId,g);}
 function observe(order:Order,event?:StoredOrderEvent){
  const acceptance=order.bonus,g=groups.get(order.id);if(!acceptance){if(g?.rows[g.position]?.orderRevision===order.revision||event?.bonusGeneration!==undefined)throw fail();return;}
  if(!event||!g||!order.clientId)throw fail();const confirming=event.action.type==='confirm';if(confirming)authority.attest(acceptance.quote,acceptance.ruleRevision);
  const relevant=bonusRelevant(event.action);if(relevant!==(event.bonusGeneration!==undefined))throw fail();
  const after=projectBonus(order,acceptance.quote,g.prior?.corrections??[]),changed=!g.prior||!equal(after,g.prior);
  function match(row:BonusTransition){if(row.orderRevision!==order.revision||row.orderId!==order.id||row.clientId!==order.clientId||row.ruleId!==acceptance!.quote.rule.id||row.ruleRevision!==acceptance!.quote.rule.revision)throw fail();}
  if(changed||confirming){const row=g.rows[g.position++];if(!row||!relevant||row.kind!==(confirming?'confirm':'order_change')||row.opId!==event.opId||row.generation!==event.bonusGeneration||!equal(row.projection,after))throw fail();match(row);g.prior=after;}
  while(g.rows[g.position]?.orderRevision===order.revision){const row=g.rows[g.position++];match(row);if(row.kind!=='correction'||!equal(row.projection,projectBonus(order,acceptance.quote,row.projection.corrections)))throw fail();g.prior=row.projection;}
  if(g.rows[g.position]&&g.rows[g.position].orderRevision<order.revision)throw fail();
 }
 return {observe,finish(){if([...groups.values()].some(g=>g.position!==g.rows.length))throw fail();return records;}};
}
