import {nonNegativeInteger,positiveInteger,roundRatioHalfUp,sumIntegers} from './money.ts';
import {calculatePrice,snapshotCatalogItem,type CatalogItem,type CatalogLineSnapshot,type PriceRule} from './catalog.ts';
import type {Unit} from './orders.ts';

/** A flat recipe/kit calculation, in kopecks per batch and thousandths of the explicit unit. No inventory or catalog writes. */
export type CostMeasure={readonly quantityMilli:number;readonly unit:Unit};
export type CostCategory='material'|'packaging'|'labor';
export type ManualCostRate={readonly kind:'manual';readonly amount:number|null;readonly basis:CostMeasure};
export type CatalogRateInput={readonly kind:'catalog';readonly item:CatalogItem};
export type CostingLineInput={readonly id:string;readonly label:string;readonly category:CostCategory;readonly consumed:CostMeasure;readonly rate:ManualCostRate|CatalogRateInput};
export type CostingOverhead={readonly kind:'fixed';readonly amount:number|null}|{readonly kind:'percent';readonly basisPoints:number};
export type CostingInput={readonly businessId:string;readonly id:string;readonly revision:number;readonly name:string;readonly kind:'recipe'|'kit';readonly output:CostMeasure;readonly lines:readonly CostingLineInput[];readonly overhead:CostingOverhead;readonly priceRule:PriceRule};
export type CatalogCostRate={readonly kind:'catalog';readonly amount:number|null;readonly basis:CostMeasure;readonly sourceKind:'product'|'service';readonly source:CatalogLineSnapshot};
export type CostingLine=Omit<CostingLineInput,'rate'>&{readonly rate:ManualCostRate|CatalogCostRate;readonly cost:number|null};
export type KnownCost={readonly amount:number|null;readonly knownSubtotal:number;readonly unknownCount:number};
export type CostingResult={readonly direct:KnownCost;readonly overheadCost:number|null;readonly batch:KnownCost;readonly unitCost:number|null;readonly unitPrice:number|null;readonly unitProfit:number|null;readonly markupBasisPoints:number|null;readonly marginBasisPoints:number|null};
export type CostingSnapshot=Omit<CostingInput,'lines'>&{readonly formatVersion:1;readonly lines:readonly CostingLine[];readonly result:CostingResult};
const units:readonly Unit[]=['piece','kg','g','liter','meter','hour','service'];
const categories:readonly CostCategory[]=['material','packaging','labor'];
function exact(value:unknown,keys:readonly string[]):boolean{return typeof value==='object'&&value!==null&&!Array.isArray(value)&&Object.keys(value).length===keys.length&&keys.every(k=>Object.hasOwn(value,k));}
function id(value:string):string{if(typeof value!=='string'||!/^[a-zA-Z0-9_-]{1,128}$/.test(value))throw new Error('Некорректный идентификатор расчёта.');return value;}
function label(value:string):string{if(typeof value!=='string'||!value.trim()||value.trim().length>200)throw new Error('Укажите название (до 200 символов).');return value.trim();}
function money(value:number|null):number|null{return value===null?null:nonNegativeInteger(value,'Сумма');}
function measure(value:CostMeasure):CostMeasure{
 if(!exact(value,['quantityMilli','unit'])||!units.includes(value.unit))throw new Error('Некорректная единица измерения.');const quantityMilli=positiveInteger(value.quantityMilli,'Количество');
 if((value.unit==='piece'||value.unit==='service')&&quantityMilli%1000!==0)throw new Error('Для штучной позиции нужно целое количество.');
 return Object.freeze({quantityMilli,unit:value.unit});
}
function rateSnapshot(input:CostingLineInput['rate'],businessId:string):ManualCostRate|CatalogCostRate{
 if(!input||typeof input!=='object')throw new Error('Не указана ставка себестоимости.');
 if(input.kind==='manual'&&exact(input,['kind','amount','basis']))return Object.freeze({kind:'manual',amount:money(input.amount),basis:measure(input.basis)});
 if(input.kind==='catalog'&&exact(input,['kind','item'])){
  const item=input.item;if(!item||typeof item!=='object'||(item.kind!=='product'&&item.kind!=='service'))throw new Error('В расчёт можно включить только товар или услугу, не вложенный рецепт или комплект.');
  const source=Object.freeze(snapshotCatalogItem(item,businessId)); // validates supplied active item and detaches its version; not a DB attestation
  return Object.freeze({kind:'catalog',sourceKind:item.kind,source,amount:source.unitCost,basis:measure({quantityMilli:1000,unit:source.unit})});
 }
 throw new Error('Некорректная ставка себестоимости.');
}
const mass=(u:Unit)=>u==='kg'||u==='g';
function consumedCost(consumed:CostMeasure,rate:ManualCostRate|CatalogCostRate):number|null{
 if(consumed.unit!==rate.basis.unit&&!(mass(consumed.unit)&&mass(rate.basis.unit)))throw new Error('Несовместимые единицы потребления и ставки.');
 if(rate.amount===null)return null;
 // In thousandths of a gram for mass, otherwise identical explicit units. BigInt avoids conversion overflow or intermediate rounding.
 const scaled=(m:CostMeasure)=>BigInt(m.quantityMilli)*(m.unit==='kg'?1000n:1n);
 return roundRatioHalfUp(BigInt(rate.amount)*scaled(consumed),scaled(rate.basis));
}
function costingLine(input:CostingLineInput,businessId:string):CostingLine{
 if(!exact(input,['id','label','category','consumed','rate'])||!categories.includes(input.category))throw new Error('Некорректная строка расчёта.');
 const consumed=measure(input.consumed),rate=rateSnapshot(input.rate,businessId);
 return Object.freeze({id:id(input.id),label:label(input.label),category:input.category,consumed,rate,cost:consumedCost(consumed,rate)});
}
function knownCost(values:readonly (number|null)[]):KnownCost{
 const known=values.filter((value):value is number=>value!==null),knownSubtotal=sumIntegers(known),unknownCount=values.length-known.length;
 return Object.freeze({amount:unknownCount?null:knownSubtotal,knownSubtotal,unknownCount});
}
function overheadSnapshot(rule:CostingOverhead):CostingOverhead{
 if(rule?.kind==='fixed'&&exact(rule,['kind','amount']))return Object.freeze({kind:'fixed',amount:money(rule.amount)});
 if(rule?.kind==='percent'&&exact(rule,['kind','basisPoints']))return Object.freeze({kind:'percent',basisPoints:nonNegativeInteger(rule.basisPoints,'Процент накладных расходов')});
 throw new Error('Укажите фиксированные или процентные накладные расходы.');
}
function priceShape(rule:PriceRule):PriceRule{
 if(rule?.kind==='manual'&&exact(rule,['kind','unitPrice'])||rule?.kind==='markup'&&exact(rule,['kind','basisPoints'])||rule?.kind==='fixed_profit'&&exact(rule,['kind','profit']))return rule;
 throw new Error('Неизвестный способ расчёта цены.');
}
const ratioBps=(profit:number|null,denominator:number|null)=>profit===null||denominator===null||denominator===0?null:roundRatioHalfUp(BigInt(profit)*10000n,BigInt(denominator));
/** Capture explicit input revision, consumed basis and detached catalog sources; every returned object/array is frozen. */
export function calculateCosting(input:CostingInput):CostingSnapshot{
 if(!exact(input,['businessId','id','revision','name','kind','output','lines','overhead','priceRule'])||(input.kind!=='recipe'&&input.kind!=='kit')||!Array.isArray(input.lines)||input.lines.length<1||input.lines.length>1000||Object.keys(input.lines).length!==input.lines.length)throw new Error('Некорректный расчёт: от одной до 1000 строк рецепта или комплекта.');
 const businessId=id(input.businessId),calculationId=id(input.id),revision=nonNegativeInteger(input.revision,'Версия расчёта'),name=label(input.name),output=measure(input.output);
 const lines=Object.freeze(Array.from(input.lines,row=>costingLine(row,businessId)));if(new Set(lines.map(row=>row.id)).size!==lines.length)throw new Error('Повторяющийся идентификатор строки расчёта.');
 const direct=knownCost(lines.map(row=>row.cost)),overhead=overheadSnapshot(input.overhead);
 const overheadCost=overhead.kind==='fixed'?overhead.amount:direct.amount===null?null:roundRatioHalfUp(BigInt(direct.amount)*BigInt(overhead.basisPoints),10000n);
 const batch=knownCost([...lines.map(row=>row.cost),overheadCost]);
 const unitCost=batch.amount===null?null:roundRatioHalfUp(BigInt(batch.amount)*1000n,BigInt(output.quantityMilli));
 const {unitPrice,priceRule}=calculatePrice(unitCost,priceShape(input.priceRule));const unitProfit=unitPrice===null||unitCost===null?null:unitPrice-unitCost;
 const result=Object.freeze({direct,overheadCost,batch,unitCost,unitPrice,unitProfit,markupBasisPoints:ratioBps(unitProfit,unitCost),marginBasisPoints:ratioBps(unitProfit,unitPrice)});
 return Object.freeze({formatVersion:1,businessId,id:calculationId,revision,name,kind:input.kind,output,lines,overhead,priceRule:Object.freeze(priceRule),result});
}
