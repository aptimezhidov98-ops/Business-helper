/** Money is integer kopecks, quantity is integer thousandths of the selected unit. */
const MAX=BigInt(Number.MAX_SAFE_INTEGER);
export function nonNegativeInteger(n: number, label = 'Значение'): number {
  if (!Number.isSafeInteger(n) || n<0) throw new Error(label+' должно быть целым неотрицательным числом.');
  return n;
}
export function positiveInteger(n: number,label='Количество'): number {
  if(nonNegativeInteger(n,label)===0)throw new Error(label+' должно быть больше нуля.');
  return n;
}
function checkedBigInt(n:bigint):number {
  if(n<0n||n>MAX)throw new Error('Сумма или количество превышает допустимый предел.');
  return Number(n);
}
/** Round an exact integer ratio to nearest integer, halves away from zero. */
export function roundRatioHalfUp(numerator:bigint,denominator:bigint):number {
  if(denominator<=0n)throw new Error('Основание расчёта должно быть больше нуля.');
  const negative=numerator<0n,value=negative?-numerator:numerator;
  const rounded=checkedBigInt((value+denominator/2n)/denominator);
  return negative&&rounded!==0?-rounded:rounded;
}
export function sumIntegers(values:readonly number[]):number {
  return checkedBigInt(values.reduce((sum,n)=>sum+BigInt(nonNegativeInteger(n)),0n));
}
function parseFixed(input:string,scale:2|3):number {
  if(typeof input!=='string')throw new Error('Введите число.');
  const normalized=input.trim();
  // Accept ordinary/nbsp/narrow-nbsp thousands separators only in complete groups.
  const re=scale===2?/^(?:[0-9]+|[0-9]{1,3}(?:[ \u00a0\u202f][0-9]{3})+)(?:[.,][0-9]{1,2})?$/:/^(?:[0-9]+|[0-9]{1,3}(?:[ \u00a0\u202f][0-9]{3})+)(?:[.,][0-9]{1,3})?$/;
  if(!re.test(normalized)||normalized.length>40)throw new Error('Некорректное число.');
  const [whole,fraction='']=normalized.replace(/[ \u00a0\u202f]/g,'').split(/[.,]/);
  return checkedBigInt(BigInt(whole)*10n**BigInt(scale)+BigInt(fraction.padEnd(scale,'0')));
}
export function parseMoney(input:string):number {return parseFixed(input,2);}
export function parseQuantity(input:string):number {return positiveInteger(parseFixed(input,3));}
export function formatMoney(kopecks:number):string {
  if(!Number.isSafeInteger(kopecks))throw new Error('Сумма должна быть целым числом копеек.');
  const value=BigInt(Math.abs(kopecks));
  const rubles=(value/100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g,' ');
  return (kopecks<0?'−':'')+rubles+','+(value%100n).toString().padStart(2,'0')+' ₽';
}
export function lineAmount(unitPrice:number,quantityMilli:number):number {
  return roundRatioHalfUp(BigInt(nonNegativeInteger(unitPrice,'Цена'))*BigInt(nonNegativeInteger(quantityMilli)),1000n);
}
export function priceFromMarkup(cost:number,markupBasisPoints:number):number {
  const c=BigInt(nonNegativeInteger(cost,'Себестоимость'));
  const bp=BigInt(nonNegativeInteger(markupBasisPoints,'Наценка'));
  return roundRatioHalfUp(c*(10000n+bp),10000n);
}
export function priceFromProfit(cost:number,profit:number):number {return sumIntegers([cost,profit]);}
export function massInGrams(input:string,unit:'kg'|'g'):number {
  const milli=parseQuantity(input);
  if(unit==='kg')return milli;
  if(unit==='g'&&milli%1000===0)return milli/1000;
  throw new Error('Масса должна выражаться целыми граммами.');
}
/** Largest-remainder proportional allocation, ties resolved by stable input order. */
export function allocateDiscount(amounts:readonly number[],discount:number):number[]{
  const total=sumIntegers(amounts);
  nonNegativeInteger(discount,'Скидка');
  if(discount>total)throw new Error('Скидка больше стоимости.');
  if(total===0)return amounts.map(()=>0);
  const denominator=BigInt(total);
  const parts=amounts.map((amount,index)=>{
    const numerator=BigInt(amount)*BigInt(discount);
    return {index,value:Number(numerator/denominator),remainder:numerator%denominator};
  });
  const result=parts.map(p=>p.value);
  const rest=discount-sumIntegers(result);
  parts.sort((a,b)=>a.remainder===b.remainder?a.index-b.index:a.remainder>b.remainder?-1:1);
  for(let i=0;i<rest;i++)result[parts[i].index]++;
  return result;
}
