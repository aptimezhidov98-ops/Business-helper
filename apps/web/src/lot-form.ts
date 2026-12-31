import {createElement as h} from 'react';
import {parseQuantity} from '../../../packages/domain/src/money.ts';
import {normalizeLotEvidence, type StockLot,type StockLotEvidence} from '../../../packages/domain/src/stock-lots.ts';
import type {StockUnit} from '../../../packages/domain/src/stock.ts';
import {formatQuantity} from './order-view.ts';
export type LotField={id:string;value:string;expiresOn:string|null;fixed:boolean;limit?:number};
export function newLotField(value='',id=crypto.randomUUID()):LotField{return {id,value,expiresOn:'',fixed:false};}
export function existingLotField(lot:StockLot,value=formatQuantity(lot.quantityMilli)):LotField{return {id:lot.id,value,expiresOn:lot.expiresOn,fixed:true,limit:lot.quantityMilli};}
export function lotFormEvidence(fields:readonly LotField[],unit:StockUnit,day:string,kind:StockLotEvidence['kind']):StockLotEvidence{
 const lots=fields.flatMap(f=>{const zero=/^0+(?:[.,]0{1,3})?$/.test(f.value.trim());if(kind==='take'&&(!f.value.trim()||zero))return [];if(f.expiresOn==='')throw Error('Укажите срок годности или отметьте, что он неизвестен.');return [{id:f.id,expiresOn:f.expiresOn,quantityMilli:zero?0:parseQuantity(f.value)}];});return normalizeLotEvidence({day,kind,lots},unit);
}
export function renderLotFields(fields:readonly LotField[],update:(next:LotField[])=>void,disabled:boolean,allowAdd:boolean){
 const change=(i:number,patch:Partial<LotField>)=>update(fields.map((f,j)=>i===j?{...f,...patch}:f));
 return h('div',null,...fields.map((f,i)=>h('fieldset',{key:f.id,disabled},h('legend',null,`Партия ${i+1}${f.fixed?' · '+f.id.slice(0,8):''}`),h('label',null,'Количество партии',h('input',{'aria-label':`Количество партии ${i+1}`,inputMode:'decimal',value:f.value,onChange:(e:React.ChangeEvent<HTMLInputElement>)=>change(i,{value:e.target.value})})),f.fixed?h('p',null,(f.expiresOn??'Срок неизвестен')+' · Было / доступно '+formatQuantity(f.limit??0)):h('div',null,h('label',null,'Годен до (включительно)',h('input',{'aria-label':`Срок партии ${i+1}`,type:'date',disabled:f.expiresOn===null,value:f.expiresOn??'',onChange:(e:React.ChangeEvent<HTMLInputElement>)=>change(i,{expiresOn:e.target.value})})),h('label',null,h('input',{type:'checkbox',checked:f.expiresOn===null,onChange:(e:React.ChangeEvent<HTMLInputElement>)=>change(i,{expiresOn:e.target.checked?null:''})}),' Срок неизвестен')),!f.fixed&&h('button',{type:'button',onClick:()=>update(fields.filter((_,j)=>i!==j))},'Убрать партию'))),allowAdd&&h('button',{type:'button',disabled,onClick:()=>update([...fields,newLotField()])},'Добавить партию'));
}
export function watchStockCivilDay(refresh:()=>void):()=>void{
 let timer:ReturnType<typeof setTimeout>;let stopped=false;function schedule(){const now=new Date(),next=new Date(now.getFullYear(),now.getMonth(),now.getDate()+1);timer=setTimeout(()=>{if(!stopped){refresh();schedule();}},Math.max(1,next.getTime()-now.getTime()+10));}schedule();return ()=>{stopped=true;clearTimeout(timer);};
}
