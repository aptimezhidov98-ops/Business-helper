import { nonNegativeInteger, positiveInteger, priceFromMarkup, priceFromProfit } from './money.ts';
import type { Unit } from './orders.ts';
import {normalizePrepaymentRule,type PrepaymentRule,type PrepaymentInput} from './prepayment.ts';

export type CatalogKind='product'|'service'|'recipe'|'kit';
export type PriceRule=
 | {readonly kind:'manual';readonly unitPrice:number|null}
 | {readonly kind:'markup';readonly basisPoints:number}
 | {readonly kind:'fixed_profit';readonly profit:number};
export type CatalogInput={
 readonly businessId:string;readonly id:string;readonly name:string;readonly kind:CatalogKind;readonly unit:Unit;
 readonly active?:boolean;readonly unitCost?:number|null;readonly priceRule:PriceRule;
};
export type CatalogRecordInput=CatalogInput&PrepaymentInput;
export type CatalogEditInput=Required<CatalogInput>&PrepaymentInput;
export type CatalogItem={
 readonly businessId:string;readonly id:string;readonly revision:number;readonly name:string;readonly kind:CatalogKind;readonly unit:Unit;
 readonly active:boolean;readonly unitCost:number|null;readonly unitPrice:number|null;readonly priceRule:PriceRule;readonly prepaymentRule?:PrepaymentRule;
};
export type CatalogPatch=Partial<Pick<CatalogItem,'name'|'kind'|'unit'|'active'|'unitCost'|'priceRule'>>&PrepaymentInput;
export type CatalogLineSnapshot={
 readonly businessId:string;readonly catalogId:string;readonly catalogVersion:number;readonly name:string;readonly unit:Unit;
 readonly unitPrice:number|null;readonly unitCost:number|null;readonly prepaymentRule?:PrepaymentRule;
};
const KINDS:readonly CatalogKind[]=['product','service','recipe','kit'];
const UNITS:readonly Unit[]=['piece','kg','g','liter','meter','hour','service'];
function checkedId(value:string):string{
 if(typeof value!=='string'||!/^[a-zA-Z0-9_-]{1,128}$/.test(value))throw new Error('Некорректный идентификатор каталога или бизнеса.');
 return value;
}
function checkedName(value:string):string{
 if(typeof value!=='string'||!value.trim()||value.trim().length>200)throw new Error('Введите название товара или услуги (до 200 символов).');
 return value.trim();
}
function checkedMoney(value:number|null,label:string):number|null{
 return value===null?null:nonNegativeInteger(value,label);
}
export function calculatePrice(cost:number|null,rule:PriceRule):{priceRule:PriceRule;unitPrice:number|null}{
 checkedMoney(cost,'Себестоимость');
 if(!rule||typeof rule!=='object')throw new Error('Выберите способ расчёта цены.');
 switch(rule.kind){
  case 'manual':{
   const unitPrice=checkedMoney(rule.unitPrice,'Цена');
   return {priceRule:{kind:'manual',unitPrice},unitPrice};
  }
  case 'markup':{
   const basisPoints=nonNegativeInteger(rule.basisPoints,'Наценка');
   return {priceRule:{kind:'markup',basisPoints},unitPrice:cost===null?null:priceFromMarkup(cost,basisPoints)};
  }
  case 'fixed_profit':{
   const profit=nonNegativeInteger(rule.profit,'Желаемая прибыль');
   return {priceRule:{kind:'fixed_profit',profit},unitPrice:cost===null?null:priceFromProfit(cost,profit)};
  }
  default:throw new Error('Неизвестный способ расчёта цены.');
 }
}
export function createCatalogItem(input:CatalogRecordInput):CatalogItem{
 if(!input||typeof input!=='object')throw new Error('Некорректная позиция каталога.');
 const businessId=checkedId(input.businessId),id=checkedId(input.id),name=checkedName(input.name);
 if(!KINDS.includes(input.kind)||!UNITS.includes(input.unit))throw new Error('Некорректный вид позиции или единица измерения.');
 const active=input.active===undefined?true:input.active;
 if(typeof active!=='boolean')throw new Error('Некорректная доступность позиции.');
 const unitCost=checkedMoney(input.unitCost===undefined?null:input.unitCost,'Себестоимость');
 return {businessId,id,name,kind:input.kind,unit:input.unit,active,unitCost,revision:0,...calculatePrice(unitCost,input.priceRule),...(input.prepaymentRule==null?{}:{prepaymentRule:normalizePrepaymentRule(input.prepaymentRule)})};
}
export function updateCatalogItem(current:CatalogItem,expectedRevision:number,patch:CatalogPatch):CatalogItem{
 if(current.revision!==expectedRevision)throw new Error('Версия позиции изменилась. Проверьте текущие данные.');
 nonNegativeInteger(current.revision,'Версия позиции');
 const revision=positiveInteger(current.revision+1,'Версия позиции');
 if(!patch||typeof patch!=='object'||Array.isArray(patch)||Object.keys(patch).some(k=>!['name','kind','unit','active','unitCost','priceRule','prepaymentRule'].includes(k)))throw new Error('Некорректное изменение позиции.');
 return {...createCatalogItem({businessId:current.businessId,id:current.id,
  name:patch.name===undefined?current.name:patch.name,
  kind:patch.kind===undefined?current.kind:patch.kind,unit:patch.unit===undefined?current.unit:patch.unit,
  active:patch.active===undefined?current.active:patch.active,
  unitCost:patch.unitCost===undefined?current.unitCost:patch.unitCost,
  priceRule:patch.priceRule===undefined?current.priceRule:patch.priceRule,prepaymentRule:patch.prepaymentRule===undefined?current.prepaymentRule:patch.prepaymentRule}),revision};
}
/** A detached value for a new order line, never a live link to the current catalog. */
export function snapshotCatalogItem(item:CatalogItem,businessId:string):CatalogLineSnapshot{
 if(checkedId(businessId)!==item.businessId)throw new Error('Позиция относится к другому бизнесу.');
 if(item.active!==true)throw new Error('Позиция каталога недоступна для нового заказа.');
 const canonical=createCatalogItem(item);
 if(canonical.unitPrice!==item.unitPrice||canonical.unitCost!==item.unitCost||canonical.name!==item.name)throw new Error('Данные позиции каталога не согласованы. Проверьте цену и название.');
 return {businessId,catalogId:canonical.id,catalogVersion:nonNegativeInteger(item.revision,'Версия позиции'),
  name:canonical.name,unit:canonical.unit,unitPrice:canonical.unitPrice,unitCost:canonical.unitCost,...(canonical.prepaymentRule?{prepaymentRule:canonical.prepaymentRule}:{})};
}
